/**
 * `eris bus run`'s daemon end to end: a real `startBus`
 * against the loopback hub (`tests/helpers/bus-hub.ts`, `BusTenant`'s semantics), real
 * `bus.sqlite`, and real sessions on `bus.sock` through the socket client the channel shim uses.
 *
 * The hub is the oracle for acks (what it received, in order), the session sockets for delivery,
 * and the persisted store for the mirrored hub position. Every wait is on an event (a log line, a
 * hub socket event, a session line), never on an interval longer than 50 ms; the reconnect backoff
 * is injected as 10 ms.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { attachSession, requestBus } from "../plugins/bus/client";
import type { BusSession } from "../plugins/bus/client";
import { RESTORE_WINDOW_MS, bindPrivate, busPaths, startBus } from "../plugins/bus/daemon";
import { probeDaemon, replaceBus } from "../plugins/bus/singleton";
import type { BusHandle, StartBusOptions } from "../plugins/bus/daemon";
import { HUB_FRAME_MAX_BYTES, backoffMs, connectHub, connectUrl } from "../plugins/bus/hub";
import { createBusLog } from "../plugins/bus/log-events";
import { runBusSend } from "../plugins/bus/verb-send";
import { runBusStatus } from "../plugins/bus/verb-status";
import { runBusSubscribe } from "../plugins/bus/verb-subscribe";
import type { VerbContext } from "../src/cli/gateway";
import { BUS_REPLAY_PAGE } from "eris/bus-contract";
import { PENDING_MAX } from "../plugins/bus/local-wire";
import type { LocalEvent, LocalReply, LocalRequest } from "../plugins/bus/local-wire";
import { openBusStore } from "../plugins/bus/store";
import type { BusStore } from "../plugins/bus/store";
import { busEnvelope } from "./helpers/bus-fixtures";
import { startBusHub } from "./helpers/bus-hub";
import type { BusHub } from "./helpers/bus-hub";

setDefaultTimeout(60_000);

const TOKEN = `sib_test_${crypto.randomUUID().replaceAll("-", "")}`;
const WAIT_MS = 2000;
const IDENTITY = { version: "v9.9.9", build: "build-a", exe: "/opt/eris/bin/eris" } as const;

let root: string;
let home: string;
let hub: BusHub;
let logs: LogRecorder;
const running: BusHandle[] = [];
const sessions: BusSession[] = [];

interface LogLine {
  readonly event: string;
  readonly [key: string]: unknown;
}

interface LogRecorder {
  readonly write: (text: string) => void;
  readonly text: () => string;
  readonly lines: (event?: string) => LogLine[];
  readonly until: (event: string, count?: number) => Promise<void>;
}

function recorder(): LogRecorder {
  let text = "";
  const waiters = new Set<() => void>();
  const lines = (event?: string): LogLine[] =>
    text
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as LogLine)
      .filter((line) => event === undefined || line.event === event);
  return {
    write(chunk) {
      text += chunk;
      for (const check of [...waiters]) check();
    },
    text: () => text,
    lines,
    until(event, count = 1) {
      if (lines(event).length >= count) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`timed out waiting for ${count} × ${event}; log:\n${text}`));
        }, WAIT_MS);
        const check = (): void => {
          if (lines(event).length < count) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve();
        };
        waiters.add(check);
      });
    },
  };
}

function options(extra: Partial<StartBusOptions> = {}): StartBusOptions {
  return {
    dir: join(home, ".eris"),
    identity: IDENTITY,
    login: { url: hub.url, token: TOKEN },
    stderr: logs.write,
    backoff: () => 10,
    hostname: "test-host",
    ...extra,
  };
}

async function start(extra: Partial<StartBusOptions> = {}): Promise<BusHandle> {
  const bus = await Effect.runPromise(startBus(options(extra)));
  running.push(bus);
  return bus;
}

async function startConnected(extra: Partial<StartBusOptions> = {}): Promise<BusHandle> {
  const before = logs.lines("bus.connected").length;
  const bus = await start(extra);
  await logs.until("bus.connected", before + 1);
  return bus;
}

async function refusal(extra: Partial<StartBusOptions> = {}) {
  return Effect.runPromise(Effect.flip(startBus(options(extra))));
}

async function call(bus: BusHandle, request: LocalRequest): Promise<LocalReply> {
  const reply = await requestBus(bus.socketPath, request);
  if (Result.isFailure(reply)) throw new Error(`requestBus failed: ${JSON.stringify(reply.failure)}`);
  return reply.success;
}

/** A verb context on the test's bus directory, and what the verb printed. */
function capture(): { readonly ctx: VerbContext; readonly out: () => string; readonly err: () => string } {
  let out = "";
  let err = "";
  const ctx = {
    env: { HOME: home, ERIS_YAKS_TOKEN: TOKEN, ERIS_YAKS_URL: hub.url },
    stdout: { write: (t: string) => void (out += t) },
    stderr: { write: (t: string) => void (err += t) },
    format: "text",
    erisDir: join(home, ".eris"),
  } as unknown as VerbContext;
  return { ctx, out: () => out, err: () => err };
}

interface Attached {
  readonly session: BusSession;
  readonly next: () => Promise<LocalEvent>;
}

async function attach(bus: BusHandle, pid: number, sessionKey?: string): Promise<Attached> {
  const attached = await attachSession(bus.socketPath, pid, undefined, sessionKey);
  if (Result.isFailure(attached)) throw new Error(`attachSession failed: ${JSON.stringify(attached.failure)}`);
  const session = attached.success;
  sessions.push(session);
  const events = session.events[Symbol.asyncIterator]();
  return {
    session,
    async next() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`session ${pid}: no event within ${WAIT_MS} ms`)), WAIT_MS);
      });
      try {
        const step = await Promise.race([events.next(), timeout]);
        if (step.done === true) throw new Error(`session ${pid} closed`);
        return step.value;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

async function subscribe(bus: BusHandle, ancestry: number[], pattern: string): Promise<LocalReply> {
  return call(bus, { op: "subscribe", ancestry, pattern });
}

/** One raw line to the socket; resolves with what came back once the daemon closes it. */
async function rawLine(bus: BusHandle, text: string): Promise<string> {
  let received = "";
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("raw socket: no close")), WAIT_MS);
    void Bun.connect({
      unix: bus.socketPath,
      socket: {
        open(socket) {
          socket.write(text);
        },
        data(_socket, chunk) {
          received += chunk.toString();
        },
        close() {
          clearTimeout(timer);
          resolve(received);
        },
      },
    });
  });
}

const mode = (path: string): number => statSync(path).mode & 0o777;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "eris-bus-d-"));
  home = join(root, "h");
  hub = startBusHub();
  logs = recorder();
});

afterEach(async () => {
  for (const session of sessions.splice(0)) session.close();
  for (const bus of running.splice(0)) await bus.stop();
  hub.stop();
  rmSync(root, { recursive: true, force: true });
});

describe("hub client", () => {
  // admits: an https login URL must connect over wss, or the bearer crosses the network in clear;
  // the URL is a plain string to the type checker
  it.each([
    ["https://gw.example.test", "wss://gw.example.test/v1/bus/connect?machine=mac-1a2b3c4d"],
    ["https://gw.example.test/", "wss://gw.example.test/v1/bus/connect?machine=mac-1a2b3c4d"],
    ["http://127.0.0.1:8787", "ws://127.0.0.1:8787/v1/bus/connect?machine=mac-1a2b3c4d"],
    ["https://gw.example.test/edge/", "wss://gw.example.test/edge/v1/bus/connect?machine=mac-1a2b3c4d"],
  ])("connects %s as %s", (login, expected) => {
    expect(connectUrl(login, "mac-1a2b3c4d")).toBe(expected);
  });

  // admits: an uncapped or jitter-free backoff leaves a machine off the bus for hours after an
  // outage, or reconnects every machine in lockstep; no type bounds a delay
  it.each([
    [0, 0.5, 1000],
    [0, 0, 800],
    [0, 0.999999, 1200],
    [3, 0.5, 8000],
    [5, 0.5, 30000],
    [10, 0.999999, 30000],
    [100000, 0.5, 30000],
  ])("waits attempt %d (random %d) %d ms", (attempt, random, expected) => {
    expect(backoffMs(attempt, () => random)).toBeCloseTo(expected, 0);
  });

  // admits: Bun's WebSocket ignores https_proxy/HTTPS_PROXY unless passed explicitly as `proxy`,
  // so a daemon or direct client in an egress-proxied sandbox fails to reach a wss:// hub, while
  // omitting `proxy` when unset (or for ws://) keeps direct and loopback connections untouched.
  it("tunnels wss:// through https_proxy / HTTPS_PROXY when set and omits proxy when unset or ws://", async () => {
    const tunnels: string[] = [];
    const proxy = createServer((socket) =>
      socket.once("data", (d) => {
        tunnels.push(d.toString().split("\r\n")[0] ?? "");
        socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      }),
    );
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const addr = proxy.address();
    if (addr === null || typeof addr === "string") throw new Error("proxy has no port");
    const proxyUrl = `http://127.0.0.1:${addr.port}`;

    const saved = {
      https_proxy: process.env.https_proxy,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      no_proxy: process.env.no_proxy,
      NO_PROXY: process.env.NO_PROXY,
    };
    const restoreEnv = () => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };
    try {
      delete process.env.no_proxy;
      delete process.env.NO_PROXY;

      for (const envVar of ["https_proxy", "HTTPS_PROXY"] as const) {
        delete process.env.https_proxy;
        delete process.env.HTTPS_PROXY;
        process.env[envVar] = proxyUrl;
        tunnels.length = 0;
        const failedBefore = logs.lines("bus.connect_failed").length;
        const link = connectHub({
          url: "https://gw.example.invalid",
          token: TOKEN,
          machine: `mac-${envVar.toLowerCase()}`,
          log: createBusLog(logs.write),
          backoff: () => 10_000,
        });
        try {
          await logs.until("bus.connect_failed", failedBefore + 1);
          // Both the WebSocket upgrade and the HTTP refusal probe must hit the proxy (2 CONNECTs);
          // before the fix, only the fetch probe reached the proxy (1 CONNECT).
          expect(tunnels).toEqual([
            "CONNECT gw.example.invalid:443 HTTP/1.1",
            "CONNECT gw.example.invalid:443 HTTP/1.1",
          ]);
        } finally {
          await link.stop();
        }
      }

      // ws:// (plain http login URL) must not route through HTTPS_PROXY even when NO_PROXY is unset.
      tunnels.length = 0;
      const loopback = connectHub({
        url: hub.url,
        token: TOKEN,
        machine: "mac-loopback",
        log: createBusLog(logs.write),
        backoff: () => 10_000,
      });
      try {
        await hub.until(() => hub.connected() === 1, "loopback connected with HTTPS_PROXY set");
        expect(tunnels).toEqual([]);
      } finally {
        await loopback.stop();
        await hub.until(() => hub.connected() === 0, "loopback closed");
      }

      delete process.env.https_proxy;
      delete process.env.HTTPS_PROXY;
      tunnels.length = 0;
      const failedBefore = logs.lines("bus.connect_failed").length;
      const direct = connectHub({
        url: "https://gw.example.invalid",
        token: TOKEN,
        machine: "mac-no-proxy",
        log: createBusLog(logs.write),
        backoff: () => 10_000,
      });
      try {
        await logs.until("bus.connect_failed", failedBefore + 1);
        expect(tunnels).toEqual([]);
      } finally {
        await direct.stop();
      }
    } finally {
      restoreEnv();
      proxy.close();
    }
  });
});

/** A status session without the pending count and age `status` adds, so a test asserts the pattern state it is about. */
const withoutPending = <S extends { readonly pending?: number; readonly oldest_pending_at?: string }>(sessions: readonly S[]): Omit<S, "pending" | "oldest_pending_at">[] =>
  sessions.map(({ pending: _p, oldest_pending_at: _o, ...rest }) => rest);

describe("startBus", () => {
  // admits: an event reaches a session that never asked for it, or misses one that did, or the
  // bearer leaks into a log line; delivery is runtime state and no type tells a token apart
  it("connects with the bearer and machine id, and delivers to subscribed sessions only", async () => {
    const bus = await startConnected();
    expect(hub.upgrades).toEqual([{ path: "/v1/bus/connect", authorization: `Bearer ${TOKEN}`, machine: bus.machineId }]);

    const all = await attach(bus, 101);
    const two = await attach(bus, 103);
    expect(await subscribe(bus, [999_999, 101], "linear:issue:*")).toEqual({ op: "subscribed", pid: 101, pattern: "linear:issue:*" });
    expect(await subscribe(bus, [103], "linear:issue:ABC-2")).toEqual({ op: "subscribed", pid: 103, pattern: "linear:issue:ABC-2" });

    hub.push(busEnvelope(1));
    hub.push(busEnvelope(2));
    expect((await all.next()).id).toBe(1);
    expect((await all.next()).id).toBe(2);
    expect(await two.next()).toEqual({ op: "event", id: 2, envelope: busEnvelope(2) });

    await hub.until(() => hub.cursor() === 2, "cursor 2");
    expect(logs.lines("bus.connected")).toHaveLength(1);
    expect(logs.text()).not.toContain(TOKEN);
  });

  // admits: a handled event is pushed again to the session that handled it (on its re-attach or a
  // hub re-push), so the operator's session acts twice on one Linear change; or one session's ack
  // hides the event from another session's catch-up (acks are per session); handled
  // state is a runtime row
  it("never pushes a handled event again to the session that handled it, while other sessions still catch up on it", async () => {
    const bus = await startConnected();
    const first = await attach(bus, 201);
    await subscribe(bus, [201], "linear:issue:*");
    hub.push(busEnvelope(1));
    hub.push(busEnvelope(2));
    expect((await first.next()).id).toBe(1);
    expect((await first.next()).id).toBe(2);

    expect(await call(bus, { op: "ack", ancestry: [201], id: 1 })).toEqual({ op: "acked", id: 1, state: "handled" });
    expect(await call(bus, { op: "ack", ancestry: [201], id: 1 })).toEqual({ op: "acked", id: 1, state: "already" });
    expect(await call(bus, { op: "ack", ancestry: [201], id: 99 })).toEqual({ op: "error", code: "unknown_event" });
    expect(await call(bus, { op: "ack", ancestry: [404], id: 1 })).toEqual({ op: "error", code: "no_session" });
    // admits: [integration] ack_many resolving no session to a fallback ref would mark a stored event handled for nobody and
    // answer acked_many; only a request naming a stored id (1) shows it.
    expect(await call(bus, { op: "ack_many", ancestry: [404], ids: [1] })).toEqual({ op: "error", code: "no_session" });

    const later = await attach(bus, 202);
    await subscribe(bus, [202], "linear:issue:*");
    expect((await later.next()).id).toBe(1);
    expect((await later.next()).id).toBe(2);

    // 201 re-attaches (its connection replaced): the restored pattern catches it up on 2, never on 1.
    const again = await attach(bus, 201);
    expect((await again.next()).id).toBe(2);

    hub.repush(1);
    hub.push(busEnvelope(3));
    expect((await again.next()).id).toBe(3);
    expect((await later.next()).id).toBe(3);
  });

  // admits: [integration] ack_many that skips sessions.acked leaves every acked seq in Session.sent until a retention prune;
  // the sent set is runtime state behind the socket, visible only through BusHandle.sentCount.
  it("ack_many releases every handled and already-handled seq from the session's sent set, and ignores unknown ids", async () => {
    const bus = await startConnected();
    const first = await attach(bus, 221);
    await subscribe(bus, [221], "linear:issue:*");
    for (const n of [1, 2, 3]) hub.push(busEnvelope(n));
    for (const n of [1, 2, 3]) expect((await first.next()).id).toBe(n);
    const ref = { pid: 221, key: null };
    expect(bus.sentCount(ref)).toBe(3);

    expect(await call(bus, { op: "ack", ancestry: [221], id: 3 })).toEqual({ op: "acked", id: 3, state: "handled" });
    expect(await call(bus, { op: "ack_many", ancestry: [221], ids: [1, 2, 3, 99] })).toEqual({ op: "acked_many", handled: 2, already: 1, unknown: [99] });
    expect(bus.sentCount(ref)).toBe(0);
  });

  // admits: [integration] a session subscribing mid-run is steered every stored match from days back, costing a
  // turn and an ack per old event; or --from-now hides the backlog from a peer session
  // instead of only from the subscriber; the backlog is stored runtime state behind the socket
  it("subscribe with from_now skips the stored backlog for that session only, and still delivers later events", async () => {
    const bus = await startConnected();
    await attach(bus, 211);
    await subscribe(bus, [211], "linear:issue:*");
    hub.push(busEnvelope(1));
    hub.push(busEnvelope(2));

    const fresh = await attach(bus, 212);
    expect(await call(bus, { op: "subscribe", ancestry: [212], pattern: "linear:issue:*", from_now: true })).toEqual({
      op: "subscribed",
      pid: 212,
      pattern: "linear:issue:*",
    });
    const peer = await attach(bus, 213);
    await subscribe(bus, [213], "linear:issue:*");
    expect((await peer.next()).id).toBe(1);
    expect((await peer.next()).id).toBe(2);

    hub.push(busEnvelope(3));
    expect((await fresh.next()).id).toBe(3);
    expect((await peer.next()).id).toBe(3);
    const pending = await call(bus, { op: "pending", ancestry: [212] });
    if (pending.op !== "pending") throw new Error(`expected pending, got ${pending.op}`);
    expect(pending.events.map((e) => e.id)).toEqual([3]);
  });

  // admits: [integration] `eris bus subscribe --from-now` stops forwarding `from_now` (verb-subscribe.ts) or the
  // flag is parsed but dropped, so the verb still replays the whole backlog; the verb-to-socket
  // forwarding is only visible against a live daemon
  it("runBusSubscribe --from-now forwards from_now and skips the backlog; without it the backlog is delivered", async () => {
    const bus = await startConnected();
    await attach(bus, 221);
    await subscribe(bus, [221], "linear:issue:*");
    hub.push(busEnvelope(1));
    hub.push(busEnvelope(2));
    const out: string[] = [];
    const verbCtx = (): VerbContext =>
      ({
        env: { HOME: home, ERIS_YAKS_TOKEN: TOKEN, ERIS_YAKS_URL: hub.url },
        stdout: { write: (t: string) => void out.push(t) },
        stderr: { write: () => undefined },
        format: "text",
        erisDir: join(home, ".eris"),
      }) as unknown as VerbContext;

    const fresh = await attach(bus, 222);
    expect(await runBusSubscribe(["linear:issue:*", "--session", "222", "--from-now"], verbCtx())).toBe(0);
    const replay = await attach(bus, 223);
    expect(await runBusSubscribe(["linear:issue:*", "--session", "223", "--backlog"], verbCtx())).toBe(0);
    expect(out.join("")).toBe("222\tlinear:issue:*\n223\tlinear:issue:*\n");

    expect((await replay.next()).id).toBe(1);
    expect((await replay.next()).id).toBe(2);
    hub.push(busEnvelope(3));
    expect((await fresh.next()).id).toBe(3);
    const pending = await call(bus, { op: "pending", ancestry: [222] });
    if (pending.op !== "pending") throw new Error(`expected pending, got ${pending.op}`);
    expect(pending.events.map((e) => e.id)).toEqual([3]);
  });

  // admits: [integration] a subscribe that latches `warned` on any reply (`warned = true`) instead of on a stale one
  // swallows the stale WARN for a pattern whose reply goes stale after a fresh first reply; staleness is daemon clock state
  it("runBusSubscribe warns once when the hub link turns stale between patterns, and not before", async () => {
    let clockMs = 1_700_000_000_000;
    const bus = await startConnected({ now: () => new Date(clockMs), pingIntervalMs: 60_000, livenessBoundMs: 45_000 });
    await attach(bus, 231);
    const out: string[] = [];
    const err: string[] = [];
    const verbCtx = {
      env: { HOME: home, ERIS_YAKS_TOKEN: TOKEN, ERIS_YAKS_URL: hub.url },
      stdout: {
        write: (t: string) => {
          out.push(t);
          // The first pattern's reply was fresh; the link goes stale before the second pattern's reply.
          if (out.length === 1) clockMs += 50_000;
        },
      },
      stderr: { write: (t: string) => void err.push(t) },
      format: "text",
      erisDir: join(home, ".eris"),
    } as unknown as VerbContext;

    const patterns = ["linear:issue:ABC-1", "linear:issue:ABC-2", "linear:issue:ABC-3"];
    expect(await runBusSubscribe([...patterns, "--session", "231"], verbCtx)).toBe(0);
    expect(out.join("")).toBe(patterns.map((p) => `231\t${p}\n`).join(""));
    expect(err.join("").split("the bus hub link is stale").length - 1).toBe(1);
    expect(err.join("")).toContain("last frame 50 s ago; bound 45 s");
  });

  // admits: [integration] mutating SessionTable before store.savePatternFromNow commits leaves the
  // failed pattern live in status and pending returning the rolled-back backlog when SQLite aborts; spans socket,
  // SessionTable, SQLite trigger and CLI verb
  it("keeps SessionTable and pending empty when store.savePatternFromNow throws on startBus", async () => {
    const bus = await startConnected();
    await attach(bus, 9001);
    for (let seq = 1; seq <= 5; seq++) hub.push(busEnvelope(seq));
    await hub.until(() => hub.cursor() === 5, "five events stored");

    const triggerDb = new Database(busPaths(join(home, ".eris")).db);
    triggerDb.run("CREATE TRIGGER boom BEFORE INSERT ON handled WHEN NEW.seq = 3 BEGIN SELECT RAISE(ABORT, 'boom'); END");
    triggerDb.close();

    const out: string[] = [];
    const err: string[] = [];
    const verbCtx = {
      env: { HOME: home, ERIS_YAKS_TOKEN: TOKEN, ERIS_YAKS_URL: hub.url },
      stdout: { write: (t: string) => void out.push(t) },
      stderr: { write: (t: string) => void err.push(t) },
      format: "text",
      erisDir: join(home, ".eris"),
    } as unknown as VerbContext;

    expect(await runBusSubscribe(["linear:issue:*", "--from-now", "--session", "9001"], verbCtx)).toBe(3);
    expect(out).toEqual([]);
    const st = await call(bus, { op: "status" });
    if (st.op !== "status") throw new Error(`expected status, got ${st.op}`);
    expect(withoutPending(st.sessions)).toEqual([{ pid: 9001, patterns: [] }]);
    const pending = await call(bus, { op: "pending", ancestry: [9001] });
    expect(pending).toEqual({ op: "pending", events: [], more: 0 });
  });

  // admits: [integration] reordering subscribe without pre-checking the 32-pattern cap writes a 33rd
  // pattern (and handled marks) to SQLite even when SessionTable refuses too_many_patterns; runtime store + SessionTable
  it("checks the 32-pattern cap before calling store.savePattern or store.savePatternFromNow", async () => {
    let storeWrites = 0;
    const bus = await startConnected({
      openStore(path, opts) {
        const inner = openBusStore(path, opts);
        return {
          ...inner,
          savePattern(session, written) {
            storeWrites += 1;
            return inner.savePattern(session, written);
          },
          savePatternFromNow(session, written, parsed) {
            storeWrites += 1;
            return inner.savePatternFromNow(session, written, parsed);
          },
        };
      },
    });
    await attach(bus, 9002);
    for (let n = 1; n <= 32; n++) {
      expect(await subscribe(bus, [9002], `linear:issue:ABC-${n}`)).toEqual({
        op: "subscribed",
        pid: 9002,
        pattern: `linear:issue:ABC-${n}`,
      });
    }
    expect(storeWrites).toBe(32);
    expect(await subscribe(bus, [9002], "linear:issue:ABC-33")).toEqual({ op: "error", code: "too_many_patterns" });
    expect(await call(bus, { op: "subscribe", ancestry: [9002], pattern: "linear:issue:ABC-34", from_now: true })).toEqual({
      op: "error",
      code: "too_many_patterns",
    });
    expect(storeWrites).toBe(32);
  });

  // admits: [integration] calling catchUp unconditionally after savePatternFromNow re-scans unhandled
  // rows at CATCH_UP_MAX even though every match was already marked handled; SQLite scan count is runtime
  it("skips catchUp when subscribe carries from_now: true", async () => {
    const unhandledLimits: number[] = [];
    const bus = await startConnected({
      openStore(path, opts) {
        const inner = openBusStore(path, opts);
        return {
          ...inner,
          unhandledMatching(patterns, limit, session) {
            unhandledLimits.push(limit);
            return inner.unhandledMatching(patterns, limit, session);
          },
        };
      },
    });
    await attach(bus, 9003);
    expect(await call(bus, { op: "subscribe", ancestry: [9003], pattern: "linear:issue:*", from_now: true })).toEqual({
      op: "subscribed",
      pid: 9003,
      pattern: "linear:issue:*",
    });
    expect(unhandledLimits.filter((l) => l === 100)).toEqual([]);

    await attach(bus, 9004);
    expect(await subscribe(bus, [9004], "linear:issue:*")).toEqual({
      op: "subscribed",
      pid: 9004,
      pattern: "linear:issue:*",
    });
    expect(unhandledLimits.filter((l) => l === 100)).toEqual([100]);
  });

  // admits: [integration] mutating SessionTable before store.removePattern / store.clearPatterns commits drops
  // the pattern from status while bus.sqlite keeps it (restored on next attach) when SQLite throws; spans socket,
  // SessionTable and the store
  it.each([
    ["removePattern", { op: "unwatch", ancestry: [9011], pattern: "linear:issue:ABC-1" }],
    ["clearPatterns", { op: "unwatch", ancestry: [9011], all: true }],
  ] as const)("keeps SessionTable patterns when store.%s throws during unwatch", async (method, request) => {
    let failing = false;
    const bus = await startConnected({
      openStore(path, opts) {
        const inner = openBusStore(path, opts);
        const boom = (): never => {
          throw new Error("boom");
        };
        return {
          ...inner,
          removePattern(session, written) {
            return failing && method === "removePattern" ? boom() : inner.removePattern(session, written);
          },
          clearPatterns(session) {
            return failing && method === "clearPatterns" ? boom() : inner.clearPatterns(session);
          },
        };
      },
    });
    await attach(bus, 9011);
    expect(await subscribe(bus, [9011], "linear:issue:ABC-1")).toMatchObject({ op: "subscribed" });
    expect(await subscribe(bus, [9011], "linear:team:ABC")).toMatchObject({ op: "subscribed" });

    failing = true;
    expect(Result.isFailure(await requestBus(bus.socketPath, request))).toBe(true);
    failing = false;

    const st = await call(bus, { op: "status" });
    if (st.op !== "status") throw new Error(`expected status, got ${st.op}`);
    expect(withoutPending(st.sessions)).toEqual([{ pid: 9011, patterns: ["linear:issue:ABC-1", "linear:team:ABC"] }]);
    expect(await call(bus, request)).toMatchObject({
      op: "unwatched",
      removed: method === "removePattern" ? ["linear:issue:ABC-1"] : ["linear:issue:ABC-1", "linear:team:ABC"],
    });
  });

  // admits: two sessions a multi-session host attaches under its one PID evict each other, share
  // patterns, or share acks, so one OpenCode TPM is woken by the other's events or loses them to
  // the other's ack; sessions and acks are runtime state behind the socket
  it("keeps two keyed sessions under one pid apart: own patterns, own catch-up, own acks", async () => {
    const bus = await startConnected();
    const a = await attach(bus, 501, "ses_a");
    const b = await attach(bus, 501, "ses_b");
    expect(await call(bus, { op: "subscribe", ancestry: [9_999, 501], session_key: "ses_a", pattern: "linear:issue:ABC-1" })).toEqual({
      op: "subscribed",
      pid: 501,
      session_key: "ses_a",
      pattern: "linear:issue:ABC-1",
    });
    await call(bus, { op: "subscribe", ancestry: [501], session_key: "ses_b", pattern: "linear:issue:*" });
    expect(await call(bus, { op: "subscribe", ancestry: [501], pattern: "linear:issue:*" })).toEqual({ op: "error", code: "no_session" });

    hub.push(busEnvelope(1, ["linear:issue:ABC-1"]));
    hub.push(busEnvelope(2, ["linear:issue:ABC-2"]));
    expect((await a.next()).id).toBe(1);
    expect((await b.next()).id).toBe(1);
    expect((await b.next()).id).toBe(2);

    expect(await call(bus, { op: "ack", ancestry: [501], session_key: "ses_a", id: 1 })).toEqual({ op: "acked", id: 1, state: "handled" });
    const pendingA = await call(bus, { op: "pending", ancestry: [501], session_key: "ses_a" });
    const pendingB = await call(bus, { op: "pending", ancestry: [501], session_key: "ses_b" });
    expect(pendingA).toEqual({ op: "pending", events: [], more: 0 });
    if (pendingB.op !== "pending") throw new Error(`expected pending, got ${pendingB.op}`);
    expect(pendingB.events.map((e) => e.id)).toEqual([1, 2]);

    const status = await call(bus, { op: "status" });
    if (status.op !== "status") throw new Error(`expected status, got ${status.op}`);
    expect(withoutPending(status.sessions)).toEqual([
      { pid: 501, session_key: "ses_a", patterns: ["linear:issue:ABC-1"] },
      { pid: 501, session_key: "ses_b", patterns: ["linear:issue:*"] },
    ]);
    const attached = logs.lines("bus.session_attached").map((line) => line.session);
    expect(attached).toEqual(["ses_a", "ses_b"]);
  });

  // admits: an `opencode serve` restart closes every keyed session and re-attaches each `ses_…` key
  // under a new pid; dropping its rows on close (as for a keyless session) loses its subscriptions and re-delivers
  // what it acked. Close, orphan and adopt span the socket, the session table and the store.
  it("a keyed session that closes and re-attaches under a new pid keeps its patterns and acks", async () => {
    const bus = await startConnected();
    const first = await attach(bus, 601, "ses_r");
    await call(bus, { op: "subscribe", ancestry: [601], session_key: "ses_r", pattern: "linear:issue:*" });
    hub.push(busEnvelope(1));
    hub.push(busEnvelope(2));
    expect((await first.next()).id).toBe(1);
    expect((await first.next()).id).toBe(2);
    expect(await call(bus, { op: "ack", ancestry: [601], session_key: "ses_r", id: 1 })).toEqual({ op: "acked", id: 1, state: "handled" });
    first.session.close();
    await logs.until("bus.session_detached");

    const again = await attach(bus, 602, "ses_r");
    expect((await again.next()).id).toBe(2);
    const status = await call(bus, { op: "status" });
    if (status.op !== "status") throw new Error(`expected status, got ${status.op}`);
    expect(withoutPending(status.sessions)).toEqual([{ pid: 602, session_key: "ses_r", patterns: ["linear:issue:*"] }]);
    const pending = await call(bus, { op: "pending", ancestry: [602], session_key: "ses_r" });
    if (pending.op !== "pending") throw new Error(`expected pending, got ${pending.op}`);
    expect(pending.events.map((e) => e.id)).toEqual([2]);
  });

  // admits: integration: orphaned rows expire only at start and on attach, so a keyed session that closes and
  // never re-attaches pins every event it had not handled in bus.sqlite for good; the window is a runtime clock
  // and the pin spans the socket, the session table and the store.
  it("stops a closed keyed session pinning events once the restore window passes, with no attach", async () => {
    let clockMs = 1_700_000_000_000;
    const bus = await startConnected({ now: () => new Date(clockMs), retention: { keep: 0, maxAgeMs: 0, every: 1 } });
    const session = await attach(bus, 801, "ses_gone");
    await call(bus, { op: "subscribe", ancestry: [801], session_key: "ses_gone", pattern: "linear:issue:*" });
    session.session.close();
    await logs.until("bus.session_detached");
    hub.push(busEnvelope(1));
    await logs.until("bus.acked", 1);
    const stored = (): number[] => {
      const db = new Database(join(home, ".eris", "bus.sqlite"), { readonly: true });
      try {
        return db.query<{ seq: number }, []>("SELECT seq FROM events ORDER BY seq").all().map((r) => r.seq);
      } finally {
        db.close();
      }
    };
    expect(stored()).toContain(1);

    clockMs += RESTORE_WINDOW_MS + 1_000;
    hub.push(busEnvelope(2, ["gh:pr:o/r#1"]));
    await logs.until("bus.acked", 2);
    expect(stored()).not.toContain(1);
  });

  // admits: unsubscribe: a daemon that reconnects after the hub removed its row re-registers the machine at the head.
  it("treats a 1000 \"unsubscribed\" close as terminal: no reconnect, hub state unsubscribed, a warn that names the fix", async () => {
    const bus = await startConnected();
    hub.unsubscribe();
    await logs.until("bus.hub_unsubscribed");
    expect(logs.lines("bus.hub_unsubscribed")).toEqual([expect.objectContaining({ fix: "eris bus run --replace" })]);
    await Bun.sleep(300);
    expect(hub.upgrades).toHaveLength(1);
    expect(logs.lines("bus.disconnected")).toHaveLength(0);
    expect(await call(bus, { op: "status" })).toMatchObject({ op: "status", hub: "unsubscribed" });
  });

  // admits: only the reason "unsubscribed" is terminal; a 1000 close for any other reason ("replaced" by another
  // connection) must still reconnect, or a daemon goes silent whenever the hub rotates its socket.
  it("reconnects after a 1000 \"replaced\" close: only \"unsubscribed\" is terminal", async () => {
    const bus = await startConnected();
    hub.replaced();
    await hub.until(() => hub.upgrades.length === 2, "the daemon to reconnect");
    expect(logs.lines("bus.hub_unsubscribed")).toHaveLength(0);
    expect(await call(bus, { op: "status" })).not.toMatchObject({ hub: "unsubscribed" });
  });

  // admits: a reconnect resets or ignores the hub cursor, so events are re-delivered or the
  // client acks from the wrong point; the cursor lives across two processes' runtime state
  it("reconnects after a drop, resumes from the hub cursor, and delivers the next event once", async () => {
    const bus = await startConnected();
    const session = await attach(bus, 301);
    await subscribe(bus, [301], "linear:issue:*");
    hub.push(busEnvelope(1));
    expect((await session.next()).id).toBe(1);
    await hub.until(() => hub.cursor() === 1, "cursor 1");

    hub.drop();
    await logs.until("bus.connected", 2);
    expect(hub.hellos).toEqual([
      { seq_head: 0, cursor: 0, floor: 0 },
      { seq_head: 1, cursor: 1, floor: 0 },
    ]);
    const read: BusStore = openBusStore(busPaths(join(home, ".eris")).db);
    try {
      expect(read.hubPosition()).toEqual({ cursor: 1, head: 1 });
    } finally {
      read.close();
    }

    hub.push(busEnvelope(2));
    expect((await session.next()).id).toBe(2);
    hub.push(busEnvelope(3));
    expect((await session.next()).id).toBe(3);
    expect(hub.upgrades).toHaveLength(2);
  });

  // admits: a push the hub already counts as delivered (at or below its cursor; a new machine's
  // cursor starts at the head) is stored and dispatched as new; the cursor is runtime state
  it("ignores a push at or below the hub cursor", async () => {
    hub.push(busEnvelope(1));
    hub.push(busEnvelope(2));
    const bus = await startConnected();
    expect(hub.hellos).toEqual([{ seq_head: 2, cursor: 2, floor: 0 }]);
    const session = await attach(bus, 351);
    await subscribe(bus, [351], "linear:issue:*");
    hub.repush(1);
    hub.push(busEnvelope(3));
    expect((await session.next()).id).toBe(3);
  });

  // admits: an event written to SQLite whose ack was lost in flight stays unacked forever, so
  // the hub's replay re-sends it; the resend on hello is the only path that acks it
  it("acks a stored event whose ack was lost when the next hello arrives", async () => {
    const bus = await startConnected();
    const session = await attach(bus, 401);
    await subscribe(bus, [401], "linear:issue:*");
    hub.dropAcks = true;
    hub.push(busEnvelope(1));
    expect((await session.next()).id).toBe(1);
    await hub.until(() => hub.acks.length === 1, "the lost ack");
    expect(hub.cursor()).toBe(0);

    hub.dropAcks = false;
    hub.drop();
    await hub.until(() => hub.cursor() === 1, "cursor 1 after hello");
    expect(hub.hellos[1]).toEqual({ seq_head: 1, cursor: 0, floor: 0 });
    expect(hub.acks).toEqual([1, 1]);

    hub.push(busEnvelope(2));
    expect((await session.next()).id).toBe(2);
  });

  /** The seqs the machine's bus.sqlite holds, ascending. */
  const storedSeqs = (): number[] => {
    const db = new Database(busPaths(join(home, ".eris")).db, { readonly: true });
    try {
      return db.query<{ seq: number }, []>("SELECT seq FROM events ORDER BY seq").all().map((row) => row.seq);
    } finally {
      db.close();
    }
  };
  const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  // admits: a machine that was down losing what was appended meanwhile (bus-wire@1's gap skip), or
  // storing it twice or acking a seq it never stored; the replay is a runtime exchange with the hub
  it.each([
    ["nothing stored", 0, 250, [0, 100, 200]],
    ["a stored prefix", 2, 205, [2, 102, 202]],
  ] as const)("replays every event appended while it was down, with %s, in pages, and acks only stored seqs", async (_label, stored, head, replays) => {
    const first = await startConnected();
    const seed = await attach(first, 440);
    await subscribe(first, [440], "linear:issue:*");
    for (let n = 1; n <= stored; n += 1) hub.push(busEnvelope(n));
    for (let n = 1; n <= stored; n += 1) await seed.next();
    await hub.until(() => hub.cursor() === stored, "the stored prefix acked");
    await first.stop();
    for (let n = stored + 1; n <= head; n += 1) hub.push(busEnvelope(n));
    hub.acks.length = 0;

    const bus = await startConnected();
    await hub.until(() => hub.cursor() === head, "cursor at the head through replay", 10_000);
    expect(hub.hellos.at(-1)).toEqual({ seq_head: head, cursor: stored, floor: 0 });
    expect(hub.replays).toEqual([...replays]);
    expect(storedSeqs()).toEqual(range(1, head));
    expect(hub.acks).toEqual([...hub.acks].sort((x, y) => x - y));
    expect(Math.max(...hub.acks)).toBe(head);
    expect(logs.lines("bus.gap_skipped")).toEqual([]);
    expect(logs.lines("bus.gap")).toEqual([]);

    const session = await attach(bus, 441);
    await subscribe(bus, [441], "linear:issue:*");
    for (let n = 0; n < 100; n += 1) await session.next();
    const next = hub.push(busEnvelope(head + 1));
    expect((await session.next()).id).toBe(next);
    await hub.until(() => hub.cursor() === next, "the next event acked live");
  });

  // admits: a push the hub sent between hello and reading the replay request reaching sessions
  // ahead of the page that re-sends it (out of order), or twice; the window is a runtime interleaving
  it("holds a push that lands before its replay page and delivers every seq once, ascending", async () => {
    const first = await startConnected();
    await first.stop();
    for (let n = 1; n <= 5; n += 1) hub.push(busEnvelope(n));
    let raced = 0;
    hub.beforeReplay = () => {
      hub.beforeReplay = null;
      raced = hub.push(busEnvelope(6));
    };

    const bus = await startConnected();
    await hub.until(() => hub.cursor() === 6, "cursor 6 through the replay");
    expect(raced).toBe(6);
    expect(storedSeqs()).toEqual(range(1, 6));
    const session = await attach(bus, 445);
    await subscribe(bus, [445], "linear:issue:*");
    const delivered: number[] = [];
    for (let n = 0; n < 6; n += 1) delivered.push((await session.next()).id);
    expect(delivered).toEqual(range(1, 6));
    expect(logs.lines("bus.gap")).toEqual([]);
  });

  // admits: the hold applying seqs out of order to live sessions; dispatch order is runtime
  it("dispatches a raced push after the replayed seqs below it to an attached session", async () => {
    const bus = await startConnected();
    const session = await attach(bus, 446);
    await subscribe(bus, [446], "linear:issue:*");
    hub.beforeReplay = () => {
      hub.beforeReplay = null;
      hub.push(busEnvelope(3));
    };
    hub.push(busEnvelope(1), { deliver: false });
    hub.push(busEnvelope(2), { deliver: false });
    hub.drop();
    await hub.until(() => hub.cursor() === 3, "cursor 3 after the reconnect replay");
    const delivered: number[] = [];
    for (let n = 0; n < 3; n += 1) delivered.push((await session.next()).id);
    expect(delivered).toEqual([1, 2, 3]);
  });

  // admits: a machine that was down skipping seqs the hub still holds, or holding its cursor below
  // seqs the hub deleted (stranded forever); the floor is hub state
  it("skips only the seqs at or below the hub's floor and replays the rest", async () => {
    const first = await startConnected();
    await first.stop();
    for (let n = 1; n <= 5; n += 1) hub.push(busEnvelope(n));
    hub.prune(3);
    hub.acks.length = 0;

    await startConnected();
    await hub.until(() => hub.cursor() === 5, "cursor at the head");
    expect(hub.hellos.at(-1)).toEqual({ seq_head: 5, cursor: 0, floor: 3 });
    expect(logs.lines("bus.gap_skipped")).toEqual([expect.objectContaining({ from: 1, to: 3 })]);
    expect(hub.acks[0]).toBe(3);
    expect(hub.replays).toEqual([3]);
    expect(storedSeqs()).toEqual([4, 5]);
  });

  // admits: a push lost mid-connection stalling the hub cursor until some later reconnect
  it("heals a push lost mid-connection with one replay, without reconnecting", async () => {
    const bus = await startConnected();
    const session = await attach(bus, 450);
    await subscribe(bus, [450], "linear:issue:*");
    hub.push(busEnvelope(1), { deliver: false });
    hub.push(busEnvelope(2));
    await hub.until(() => hub.cursor() === 2, "cursor 2 after the heal");
    expect(hub.replays).toEqual([0]);
    expect(hub.upgrades).toHaveLength(1);
    expect(storedSeqs()).toEqual([1, 2]);
    expect(new Set([(await session.next()).id, (await session.next()).id])).toEqual(new Set([1, 2]));
  });

  // admits: a row the client refuses inside a page acked as stored, or re-requested forever
  it("keeps the cursor below a replayed row it refuses, and asks for it once", async () => {
    const first = await startConnected();
    await first.stop();
    hub.push(busEnvelope(1));
    hub.pushRaw({ envelope: "bus-envelope@1", type: "nope" });
    hub.push(busEnvelope(3));

    const bus = await startConnected();
    await logs.until("bus.gap");
    await hub.until(() => hub.cursor() === 1, "cursor at the last contiguous stored seq");
    expect(storedSeqs()).toEqual([1, 3]);
    expect(logs.lines("bus.frame_refused")).toEqual([expect.objectContaining({ reason: "schema", seq: 2 })]);
    expect(hub.replays).toEqual([0]);

    const session = await attach(bus, 460);
    await subscribe(bus, [460], "linear:issue:*");
    expect((await session.next()).id).toBe(1);
    expect((await session.next()).id).toBe(3);
    hub.push(busEnvelope(4));
    expect((await session.next()).id).toBe(4);
    expect(storedSeqs()).toEqual([1, 3, 4]);
    expect(hub.cursor()).toBe(1);
    expect(hub.replays).toEqual([0]);
  });

  // admits: integration: after a quarantine skip the cursor waits out the debounce, so a drop in that
  // window replays the refused row again; the two-connection refusal is a runtime hub exchange
  it("flushes at once past a quarantined row", async () => {
    await startConnected({ ackDebounceMs: 60_000 });
    hub.push(busEnvelope(1));
    hub.pushRaw({ envelope: "bus-envelope@1", type: "nope" });
    hub.push(busEnvelope(3));
    await logs.until("bus.frame_refused", 2);
    await Bun.sleep(20);
    expect(hub.acks).toEqual([]);

    hub.drop();
    await hub.until(() => hub.cursor() === 3, "the cursor past the quarantined row");
    expect(hub.acks).toEqual([1, 3]);
    expect(logs.lines("bus.seq_skipped")).toEqual([expect.objectContaining({ seq: 2 })]);
  });

  // admits: integration: a row refused on every decode holds the cursor across reconnects; real startBus + SQLite + socket + loopback hub are wired together so no type or lint rule sees reconnect replay loops
  it("skips a row it refused on two connections, logging its seq at error, and stops replaying above it", async () => {
    const bus = await startConnected();
    const session = await attach(bus, 462);
    await subscribe(bus, [462], "linear:issue:*");
    hub.push(busEnvelope(1));
    hub.pushRaw({ envelope: "bus-envelope@1", type: "nope" });
    hub.push(busEnvelope(3));
    await logs.until("bus.gap");
    await hub.until(() => hub.replays.length === 1 && hub.cursor() === 1, "first connection heals once and stays at 1");
    expect(logs.lines("bus.seq_skipped")).toEqual([]);

    hub.drop();
    await hub.until(() => hub.cursor() === 3, "second connection skips the refused seq and acks past it");
    expect(logs.lines("bus.seq_skipped")).toEqual([expect.objectContaining({ seq: 2 })]);
    expect(logs.text()).toContain('"level":"error"');
    expect(storedSeqs()).toEqual([1, 3]);

    hub.drop();
    await hub.until(() => hub.hellos.length === 3, "third connection");
    hub.push(busEnvelope(4));
    expect(hub.replays).toEqual([1, 1]);
    await hub.until(() => hub.cursor() === 4, "cursor 4");
    expect(storedSeqs()).toEqual([1, 3, 4]);
    expect(new Set([(await session.next()).id, (await session.next()).id, (await session.next()).id])).toEqual(new Set([1, 3, 4]));
  });

  // admits: integration: quarantine returning on the first unstored seq leaves later skewed rows for
  // extra reconnects, while skipping on a same-connection second replay breaks the 2-connection rule
  it("skips >=2 skewed poison rows on connection 2 while never skipping on a same-connection second replay", async () => {
    const bus = await startConnected();
    const session = await attach(bus, 463);
    await subscribe(bus, [463], "linear:issue:*");
    hub.push(busEnvelope(1));
    hub.pushRaw({ envelope: "bus-envelope@1", type: "nope" }); // seq 2
    hub.push(busEnvelope(3));
    hub.pushRaw({ envelope: "bus-envelope@1", type: "nope" }); // seq 4
    hub.push(busEnvelope(5));
    await logs.until("bus.gap");
    await hub.until(() => hub.replays.length === 1 && hub.cursor() === 1, "first replay stays at cursor 1");

    // A live gap above the stuck cursor on the same connection does not skip 2 or 4 yet;
    // seq 7 is stored immediately and seq 6 waits for the next reconnect's replay.
    hub.push(busEnvelope(6), { deliver: false });
    hub.push(busEnvelope(7));
    const liveDeadline = Date.now() + WAIT_MS;
    while (!storedSeqs().includes(7)) {
      if (Date.now() > liveDeadline) throw new Error("timed out waiting for seq 7 to store");
      await Bun.sleep(10);
    }
    expect(hub.cursor()).toBe(1);
    expect(logs.lines("bus.seq_skipped")).toEqual([]);

    // Reconnect: connection 2 must skip both seq 2 and seq 4 in one pass, heal seq 6, and ack straight to 7.
    hub.drop();
    await hub.until(() => hub.cursor() === 7, "second connection skips both poison rows and reaches 7");
    expect(logs.lines("bus.seq_skipped")).toEqual([
      expect.objectContaining({ seq: 2, refused_connections: 2 }),
      expect.objectContaining({ seq: 4, refused_connections: 2 }),
    ]);

    hub.drop();
    await hub.until(() => hub.hellos.length === 3, "third connection sends no replay");
    hub.push(busEnvelope(8));
    await hub.until(() => hub.cursor() === 8, "cursor 8");
    expect(hub.replays).toEqual([1, 1]);
    expect(storedSeqs()).toEqual([1, 3, 5, 6, 7, 8]);
    const got: number[] = [];
    for (let i = 0; i < 6; i++) got.push((await session.next()).id);
    expect(new Set(got)).toEqual(new Set([1, 3, 5, 6, 7, 8]));
  });

  // admits: integration: multi-page replay (> BUS_REPLAY_PAGE) with poison rows across pages leaves
  // later-page poison rows unrecorded or re-scans earlier gaps; real pagination over loopback hub
  it("skips poison rows across multiple replay pages within two connections", async () => {
    const first = await startConnected();
    await first.stop();
    const total = BUS_REPLAY_PAGE + 5;
    for (let seq = 1; seq <= total; seq++) {
      if (seq === 2 || seq === total - 1) hub.pushRaw({ envelope: "bus-envelope@1", type: "nope" });
      else hub.push(busEnvelope(seq));
    }

    await startConnected();
    await hub.until(() => hub.replays.length === 2, "connection 1 sends both replay requests");
    const deadline = Date.now() + WAIT_MS;
    while (!storedSeqs().includes(total)) {
      if (Date.now() > deadline) throw new Error("timed out waiting for page 2 rows to store");
      await Bun.sleep(10);
    }
    await hub.until(() => hub.cursor() === 1, "the prefix below the first poison row acked");
    expect(logs.lines("bus.seq_skipped")).toEqual([]);

    hub.drop();
    await hub.until(() => hub.cursor() === total, "connection 2 skips poison rows across both pages");
    expect(logs.lines("bus.seq_skipped")).toEqual([
      expect.objectContaining({ seq: 2, refused_connections: 2 }),
      expect.objectContaining({ seq: total - 1, refused_connections: 2 }),
    ]);

    hub.drop();
    await hub.until(() => hub.hellos.length === 4, "connection 3 connects at head with no replay");
    await logs.until("bus.connected", 4);
    hub.push(busEnvelope(total + 1));
    await hub.until(() => hub.cursor() === total + 1, "head advances without replay");
    expect(hub.replays).toEqual([0, BUS_REPLAY_PAGE, 1, BUS_REPLAY_PAGE + 1]);
  });

  // admits: integration: counting connection - earlier + 1 inflates refused_connections across an
  // interrupted reconnect that never received a replay page
  it("counts only distinct connections that replayed a refused seq in refused_connections", async () => {
    await startConnected();
    hub.push(busEnvelope(1));
    hub.pushRaw({ envelope: "bus-envelope@1", type: "nope" });
    hub.push(busEnvelope(3));
    await logs.until("bus.gap");
    await hub.until(() => hub.replays.length === 1 && hub.cursor() === 1, "connection 1 records refusal");

    // Connection 2 connects (hello) and requests replay, but drops before `replayed` arrives.
    hub.beforeReplay = () => {
      hub.beforeReplay = null;
      hub.drop();
    };
    hub.drop();
    await hub.until(() => hub.hellos.length === 3 && hub.cursor() === 3, "connection 3 completes second replay and skips");
    expect(logs.lines("bus.seq_skipped")).toEqual([expect.objectContaining({ seq: 2, refused_connections: 2 })]);
  });

  // admits: integration: a second replay on the same connection after an earlier gap heals must
  // not skip a seq that was only refused on this single connection
  it("does not skip a refused row on a second replay within the same connection", async () => {
    const untilStored = async (seq: number, what: string): Promise<void> => {
      for (const deadline = Date.now() + WAIT_MS; !storedSeqs().includes(seq); await Bun.sleep(10)) {
        if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
      }
    };
    await startConnected();
    hub.push(busEnvelope(1));
    hub.pushRaw({ envelope: "bus-envelope@1", type: "nope" }); // seq 2 (later healed)
    hub.push(busEnvelope(3));
    hub.pushRaw({ envelope: "bus-envelope@1", type: "nope" }); // seq 4 (stays poison)
    hub.push(busEnvelope(5));
    await logs.until("bus.gap");
    await hub.until(() => hub.replays.length === 1 && hub.cursor() === 1, "first replay records 2 and 4");

    // Healing seq 2 advances prefix to 3. Seq 6 is withheld and 7 arrives live, so seq 6 reaches the
    // client only in the second replay page; seq 8 is a live marker pushed after that page's
    // `replayed` frame, so once 8 is stored on this socket onReplayed has already run.
    hub.repush(2, busEnvelope(2));
    await hub.until(() => hub.cursor() === 3, "prefix advances to 3");
    hub.push(busEnvelope(6), { deliver: false });
    hub.push(busEnvelope(7));
    await hub.until(() => hub.replays.length === 2, "second replay on connection 1 covers seq 4");
    await untilStored(6, "seq 6 arrives in the second replay page");
    hub.push(busEnvelope(8));
    await untilStored(8, "marker after the second replayed frame");
    expect(hub.cursor()).toBe(3);
    expect(logs.lines("bus.seq_skipped")).toEqual([]);

    hub.drop();
    await hub.until(() => hub.cursor() === 8, "connection 2 skips seq 4 and reaches 8");
    expect(logs.lines("bus.seq_skipped")).toEqual([expect.objectContaining({ seq: 4, refused_connections: 2 })]);
  });

  // admits: a hook-driven reader (a session whose channel the host drops) sees nothing, an event
  // that is already handled, or more than one reply line holds; the list is stored runtime state
  it("answers pending with the session's unhandled matching events, newest PENDING_MAX oldest first", async () => {
    const bus = await startConnected();
    for (let n = 1; n <= 10; n += 1) hub.push(busEnvelope(n));
    await hub.until(() => hub.cursor() === 10, "ten events stored and acked");
    const session = await attach(bus, 481);
    expect(await call(bus, { op: "pending", ancestry: [481] })).toEqual({ op: "pending", events: [], more: 0 });
    await subscribe(bus, [481], "linear:issue:*");
    for (let n = 1; n <= 10; n += 1) await session.next();

    const first = await call(bus, { op: "pending", ancestry: [481, 1] });
    if (first.op !== "pending") throw new Error(`expected pending, got ${first.op}`);
    expect(first.events.map((e) => e.id)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    expect(first.more).toBe(2);

    await call(bus, { op: "ack", ancestry: [481], id: 10 });
    await call(bus, { op: "ack", ancestry: [481], id: 4 });
    const second = await call(bus, { op: "pending", ancestry: [481] });
    if (second.op !== "pending") throw new Error(`expected pending, got ${second.op}`);
    expect(second.events.map((e) => e.id)).toEqual([1, 2, 3, 5, 6, 7, 8, 9]);
    expect(second.more).toBe(0);
  });

  // admits: pending marks events sent, so a later subscribe's catch-up skips them and a second
  // session never gets them; the sent-once set is runtime state
  it("leaves catch-up untouched: pending before a subscribe does not mark anything sent", async () => {
    const bus = await startConnected();
    hub.push(busEnvelope(1));
    hub.push(busEnvelope(2));
    await hub.until(() => hub.cursor() === 2, "both stored and acked");
    const a = await attach(bus, 491);
    await subscribe(bus, [491], "linear:issue:*");
    expect((await a.next()).id).toBe(1);
    expect((await a.next()).id).toBe(2);
    const b = await attach(bus, 492);
    await subscribe(bus, [492], "linear:issue:ABC-1");
    const pending = await call(bus, { op: "pending", ancestry: [492] });
    if (pending.op !== "pending") throw new Error(`expected pending, got ${pending.op}`);
    expect(pending.events.map((e) => e.id)).toEqual([1]);
    await subscribe(bus, [492], "linear:issue:ABC-2");
    expect((await b.next()).id).toBe(1);
    expect((await b.next()).id).toBe(2);
  });

  // admits: pending answers a caller no session owns with a result instead of a refusal
  it("refuses pending from an ancestry with no session", async () => {
    const bus = await startConnected();
    expect(await call(bus, { op: "pending", ancestry: [999999] })).toEqual({ op: "error", code: "no_session" });
  });

  // admits: an ack sent for an event whose write failed tells the hub it is on disk when it is
  // not; the order of the write and the ack is not a type property
  it("sends no ack when the store write fails, closes 1011 and reconnects", async () => {
    let failures = 1;
    const failing = (path: string, opts?: Parameters<typeof openBusStore>[1]): BusStore => {
      const store = openBusStore(path, opts);
      return {
        ...store,
        insert(seq, envelope) {
          if (failures > 0) {
            failures -= 1;
            throw Object.assign(new Error(`disk full at ${path}`), { name: "SQLiteError" });
          }
          return store.insert(seq, envelope);
        },
      };
    };
    const bus = await startConnected({ openStore: failing });
    const session = await attach(bus, 601);
    await subscribe(bus, [601], "linear:issue:*");

    hub.push(busEnvelope(1));
    await hub.until(() => hub.closes.includes(1011) && hub.hellos.length === 2, "close 1011 then a reconnect");
    expect(logs.lines("bus.store_failed")).toEqual([expect.objectContaining({ seq: 1, error: "SQLiteError" })]);
    expect(logs.text()).not.toContain("disk full");

    // The reconnect replays seq 1, so the ack the hub sees is for a stored row, never a skip.
    await hub.until(() => hub.cursor() === 1, "cursor 1 once the replay stores it");
    expect((await session.next()).id).toBe(1);
    expect(hub.replays).toEqual([0]);
    expect(logs.lines("bus.gap_skipped")).toEqual([]);
    expect(hub.acks).toEqual([1]);

    hub.push(busEnvelope(2));
    expect((await session.next()).id).toBe(2);
    await hub.until(() => hub.cursor() === 2, "cursor 2");
    expect(hub.acks).toEqual([1, 2]);
  });

  // admits: [integration] a daemon whose store refuses every event write reconnects at the shortest wait for ever, and
  // nobody is told: each hello resets the wait although no event was stored. The injected backoff sees each attempt.
  it("waits longer on each reconnect while the store refuses event writes, and names the fault until one lands", async () => {
    let refusing = true;
    const failing = (path: string, opts?: Parameters<typeof openBusStore>[1]): BusStore => {
      const store = openBusStore(path, opts);
      return {
        ...store,
        insert(seq, envelope) {
          if (refusing) throw Object.assign(new Error(`disk full at ${path}`), { name: "SQLiteError", code: "SQLITE_FULL" });
          return store.insert(seq, envelope);
        },
      };
    };
    const attempts: number[] = [];
    const bus = await startConnected({ openStore: failing, backoff: (attempt) => (attempts.push(attempt), 10) });
    await attach(bus, 602);
    hub.push(busEnvelope(1));
    await hub.until(() => hub.hellos.length >= 5, "four reconnects");
    expect(attempts.slice(0, 4)).toEqual([0, 1, 2, 3]);
    expect(logs.lines("bus.store_failed")[0]).toMatchObject({ seq: 1, error: "SQLiteError", code: "SQLITE_FULL" });

    const first = logs.lines("bus.store_failed")[0]?.timestamp as string;
    const status = await call(bus, { op: "status" });
    if (status.op !== "status") throw new Error("not a status");
    expect(status.store_fault?.code).toBe("SQLITE_FULL");
    expect(Math.abs(Date.parse(status.store_fault?.since ?? "") - Date.parse(first))).toBeLessThan(1000);
    const shown = capture();
    expect(await runBusStatus([], shown.ctx)).toBe(0);
    expect(shown.out()).toContain("SQLITE_FULL");
    expect(shown.out()).toContain("docs/ERRORS.md#bus-store-unwritable");
    const warned = capture();
    expect(await runBusSubscribe(["linear:issue:*", "--session", "602"], warned.ctx)).toBe(0);
    expect(warned.err()).toContain("cannot store events (SQLITE_FULL since ");

    refusing = false;
    await hub.until(() => hub.cursor() === 1, "seq 1 stored and acked");
    expect(await call(bus, { op: "status" })).not.toHaveProperty("store_fault");
    const before = attempts.length;
    hub.drop();
    await logs.until("bus.connected", hub.hellos.length + 1);
    expect(attempts[before]).toBe(0);
  });

  // admits: [integration] two machines on one copied store replace each other's socket at the shortest wait for ever and
  // neither says why; only two daemons against one hub produce the replacement.
  it("backs off and names the cause when another daemon with the same machine id keeps replacing it, until that one stops", async () => {
    const attempts: number[] = [];
    const seeded = await startConnected();
    await seeded.stop();
    const copy = join(root, "copy");
    mkdirSync(copy, { mode: 0o700 });
    copyFileSync(busPaths(join(home, ".eris")).db, busPaths(copy).db);

    const mine = await startConnected({ backoff: (attempt) => (attempts.push(attempt), 5), hubSettleMs: 300 });
    const other = await start({ dir: copy, backoff: () => 5, stderr: () => {} });
    expect(other.machineId).toBe(mine.machineId);
    await hub.until(() => attempts.some((attempt) => attempt >= 3), "the wait to grow");
    expect(logs.lines("bus.hub_contested")).toHaveLength(1);
    expect(await call(mine, { op: "status" })).toMatchObject({ hub_contested: { since: expect.any(String) } });
    const shown = capture();
    expect(await runBusStatus([], shown.ctx)).toBe(0);
    expect(shown.out()).toContain("eris bus run --new-machine-id --detach");

    await other.stop();
    await logs.until("bus.hub_settled");
    expect(await call(mine, { op: "status" })).not.toHaveProperty("hub_contested");
  });

  // admits: [integration] a handover replaces the old daemon's socket with the same machine id, so counting it would report
  // a duplicate machine on every upgrade.
  it("never reads repeated handovers as another machine", async () => {
    let bus = await startConnected();
    for (let i = 0; i < 4; i++) {
      await call(bus, { op: "handover" });
      const next = await startConnected();
      await bus.handedOver;
      bus = next;
    }
    expect(hub.closes).toEqual([1000, 1000, 1000, 1000]);
    expect(logs.lines("bus.hub_contested")).toEqual([]);
    expect(await call(bus, { op: "status" })).not.toHaveProperty("hub_contested");
  });

  // admits: [integration] a successor under a new machine id takes the sessions, and the hub tells the daemon still
  // handing over; marking them away in the store both share would leave the successor deaf to them.
  it("a handing-over daemon does not mark a session its successor took as away", async () => {
    const first = await startConnected();
    await call(first, { op: "channel_bind", session: "ses_taken", runtime: "opencode" });
    await hub.until(() => hub.attached().includes("ses_taken"), "the attach");
    await call(first, { op: "handover" });
    hub.takeSession("ses_taken");
    hub.push(busEnvelope(1));
    await hub.until(() => hub.cursor() === 1, "the old daemon reading past the session_handover");

    const next = await startConnected();
    await first.handedOver;
    expect(await call(next, { op: "status" })).not.toHaveProperty("handoffs");
  });

  // admits: [integration] a store copied to another machine keeps connecting as the first one and takes its sessions; the
  // id, the bindings and what the hub is sent meet only here.
  it("takes a new machine id, without the copied sessions, on another device; the same device keeps its id", async () => {
    const first = await startConnected({ deviceId: "device-a" });
    await call(first, { op: "channel_bind", session: "ses_first", runtime: "opencode" });
    await first.stop();

    const again = await startConnected({ deviceId: "device-a" });
    expect(again.machineId).toBe(first.machineId);
    await hub.until(() => hub.attached(first.machineId).includes("ses_first"), "the kept session");
    await again.stop();

    const moved = await startConnected({ deviceId: "device-b" });
    expect(moved.machineId).not.toBe(first.machineId);
    expect(logs.lines("bus.machine_rekeyed")).toEqual([expect.objectContaining({ replaced: first.machineId, reason: "device" })]);
    expect(await call(moved, { op: "status" })).toMatchObject({ channel_sessions: [] });
    expect(hub.attached(moved.machineId)).toEqual([]);
    await moved.stop();

    const forced = await startConnected({ deviceId: "device-b", newMachineId: true });
    expect(forced.machineId).not.toBe(moved.machineId);
  });

  // admits: a frame the contract refuses is acted on or acked, so a malformed or hostile push is
  // stored, delivered, or claimed as on disk; the bound is checked before parse
  // The hub seq the bad frame took (none for a frame with no seq), and the seq its refusal line
  // names: an oversize frame is dropped before it is parsed, so its line names none.
  it.each([
    ["schema", (h: BusHub) => h.pushRaw({ ...busEnvelope(1), envelope: "bus-envelope@0" }), 1, 1],
    ["oversize", (h: BusHub) => h.pushRaw({ ...busEnvelope(1), facts: { pad: "x".repeat(HUB_FRAME_MAX_BYTES) } }), 1, undefined],
    ["not_json", (h: BusHub) => h.sendRaw("{not json"), undefined, undefined],
  ] as const)("drops a %s event frame and never acks it", async (reason, send, refusedSeq, loggedSeq) => {
    const bus = await startConnected();
    const session = await attach(bus, 701);
    await subscribe(bus, [701], "linear:issue:*");

    send(hub);
    const next = hub.push(busEnvelope(2));
    expect((await session.next()).id).toBe(next);
    // A refused event leaves a gap, which asks for one replay; the hub re-sends the same bad row,
    // refused again, and the cursor stays below it.
    if (refusedSeq !== undefined) {
      await logs.until("bus.frame_refused", 2);
      expect(hub.replays).toEqual([0]);
    }
    const refused = logs.lines("bus.frame_refused");
    expect(refused).toHaveLength(refusedSeq === undefined ? 1 : 2);
    expect(refused[0]).toMatchObject({ reason });
    expect(refused[0]?.seq).toBe(loggedSeq);

    if (refusedSeq === undefined) {
      await hub.until(() => hub.cursor() === next, "the next event acked");
      expect(hub.acks).toEqual([next]);
      return;
    }
    hub.repush(refusedSeq, busEnvelope(1));
    expect((await session.next()).id).toBe(refusedSeq);
    await hub.until(() => hub.cursor() === next, "cursor past the refilled seq");
    expect(hub.acks).toEqual([next]);
  });

  // admits: subscriptions outlive the connection that made them, or a re-attached PID keeps two
  // live connections, so events go to a dead or superseded session; session state is runtime
  it("drops a session's subscriptions with its connection, and a re-attach closes the old one", async () => {
    const bus = await startConnected();
    const gone = await attach(bus, 801);
    await subscribe(bus, [801], "linear:issue:ABC-1");
    gone.session.close();
    await logs.until("bus.session_detached");
    expect(await subscribe(bus, [801], "linear:issue:ABC-1")).toEqual({ op: "error", code: "no_session" });

    const again = await attach(bus, 801);
    await subscribe(bus, [801], "linear:issue:ABC-2");
    hub.push(busEnvelope(1));
    hub.push(busEnvelope(2));
    expect((await again.next()).id).toBe(2);

    // A re-attach of a PID the daemon closed itself restores that PID's patterns: the
    // restored ABC-2 catches up 2 first, then the new glob adds 1 and 3.
    const third = await attach(bus, 801);
    await again.session.closed;
    await subscribe(bus, [801], "linear:issue:*");
    hub.push(busEnvelope(3));
    expect([(await third.next()).id, (await third.next()).id, (await third.next()).id]).toEqual([2, 1, 3]);
  });

  // admits: a catch-up burst larger than the socket takes in one write loses or splices bytes, so
  // the session's lines stop decoding; observed: a unix socket write accepts only 8 KiB at once
  it("delivers a 100-event catch-up of large envelopes whole and in order", async () => {
    const bus = await startConnected();
    const subjects = (n: number): string[] =>
      Array.from({ length: 16 }, (_, i) => `linear:project:p${n}-${i}-${"a".repeat(230)}`);
    for (let n = 1; n <= 100; n += 1) hub.push(busEnvelope(n, subjects(n)));
    await hub.until(() => hub.cursor() === 100, "cursor 100");

    const session = await attach(bus, 901);
    await subscribe(bus, [901], "linear:project:*");
    const received: number[] = [];
    for (let n = 1; n <= 100; n += 1) {
      const event = await session.next();
      expect(event.envelope).toEqual(busEnvelope(n, subjects(n)));
      received.push(event.id);
    }
    expect(received).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
  });

  // admits: boundary-io: a raised limit does not reach the session table, or a full daemon's status line outgrows what
  // `eris bus status` reads, so a working daemon looks dead; the line's size is only known once it is written
  it("holds as many sessions as it is set to, and still answers status when they are all full", async () => {
    const bus = await startConnected({ maxSessions: 256 });
    for (let pid = 1; pid <= 256; pid += 1) {
      const attached = await attachSession(bus.socketPath, pid);
      if (Result.isFailure(attached)) throw new Error(`session ${pid} refused`);
      sessions.push(attached.success);
      for (let n = 0; n < 32; n += 1) {
        const subject = `linear:project:${n}-`.padEnd(255, "a");
        expect((await subscribe(bus, [pid], subject)).op).toBe("subscribed");
      }
    }
    expect(await attachSession(bus.socketPath, 257)).toEqual(Result.fail({ reason: "refused", code: "too_many_sessions" }));
    const probe = await Effect.runPromise(probeDaemon(bus.socketPath));
    expect(probe).toMatchObject({ kind: "running", status: { max_sessions: 256 } });
  }, 60_000);

  // admits: a local process opens unbounded sessions, patterns or line buffers in the daemon;
  // the bounds are runtime counts
  it("refuses past the session and pattern caps, and refuses bad or oversize lines", async () => {
    const bus = await startConnected();
    for (let pid = 1; pid <= 64; pid += 1) {
      const attached = await attachSession(bus.socketPath, pid);
      if (Result.isFailure(attached)) throw new Error(`session ${pid} refused`);
      sessions.push(attached.success);
    }
    const over = await attachSession(bus.socketPath, 65);
    expect(over).toEqual(Result.fail({ reason: "refused", code: "too_many_sessions" }));

    for (let n = 1; n <= 32; n += 1) {
      expect(await subscribe(bus, [1], `linear:issue:ABC-${n}`)).toEqual({ op: "subscribed", pid: 1, pattern: `linear:issue:ABC-${n}` });
    }
    expect(await subscribe(bus, [1], "linear:issue:ABC-33")).toEqual({ op: "error", code: "too_many_patterns" });
    expect(await subscribe(bus, [1], "linear:issue:ABC-1")).toEqual({ op: "subscribed", pid: 1, pattern: "linear:issue:ABC-1" });
    expect(await subscribe(bus, [2], "linear:**")).toEqual({ op: "error", code: "bad_pattern" });

    const badRequest = '{"op":"error","code":"bad_request"}\n';
    expect(await rawLine(bus, `${"x".repeat(5000)}`)).toBe(badRequest);
    expect(await rawLine(bus, `${"x".repeat(5000)}\n`)).toBe(badRequest);
    expect(await rawLine(bus, '{"op":"attach","pid":1,"extra":true}\n')).toBe(badRequest);
  });

  // admits: the event log or the socket is readable or connectable by another local user, or an
  // existing ~/.eris is chmodded behind the operator's back; file modes are runtime
  it.each([
    ["a fresh home", false, 0o700],
    ["an existing 0755 ~/.eris", true, 0o755],
  ] as const)("keeps bus.sqlite, its WAL and bus.sock 0600 under %s", async (_label, existing, dirMode) => {
    if (existing) {
      mkdirSync(join(home, ".eris"), { recursive: true });
      chmodSync(join(home, ".eris"), 0o755);
    }
    const bus = await startConnected();
    hub.push(busEnvelope(1));
    await hub.until(() => hub.cursor() === 1, "cursor 1");
    const paths = busPaths(join(home, ".eris"));
    expect(mode(paths.dir)).toBe(dirMode);
    expect(mode(paths.db)).toBe(0o600);
    expect(mode(`${paths.db}-wal`)).toBe(0o600);
    expect(mode(bus.socketPath)).toBe(0o600);
  });

  // admits: two `bus run` share one home and unlink each other's socket or double-ack; the
  // exclusion is a runtime lock
  it("refuses a second start on the same home with bus-already-running", async () => {
    const bus = await startConnected();
    // Both daemons run in this test process, whose command line is not eris bus run.
    // Both daemons run in this process: the first one's live handle is what makes it a daemon.
    const err = await refusal();
    expect({ slug: String(err.slug), exitCode: err.exitCode }).toEqual({ slug: "bus-already-running", exitCode: 3 });
    expect(existsSync(bus.socketPath)).toBe(true);
    hub.push(busEnvelope(1));
    await hub.until(() => hub.cursor() === 1, "the first daemon still acking");
  });

  // admits: a consumer that stops taking events lets the client buffer every push for the session's
  // whole life; queue depth is runtime
  it("closes a session whose consumer leaves more than its buffer cap untaken", async () => {
    const bus = await startConnected();
    const attached = await attachSession(bus.socketPath, 611, undefined, undefined, 3);
    if (Result.isFailure(attached)) throw new Error(`attachSession failed: ${JSON.stringify(attached.failure)}`);
    sessions.push(attached.success);
    await subscribe(bus, [611], "linear:issue:*");
    for (let n = 1; n <= 5; n++) hub.push(busEnvelope(n, ["linear:issue:ABC-1"]));
    await Promise.race([attached.success.closed, Bun.sleep(WAIT_MS).then(() => Promise.reject(new Error("session never closed")))]);
    const taken: number[] = [];
    for await (const event of attached.success.events) taken.push(event.id);
    expect(taken).toEqual([1, 2, 3]);
  });

  // admits: bus.sock exists with the umask's bits until a chmod after bind, so another user can
  // connect in that window when ~/.eris is 0755; or the bind narrows the process-wide umask, which
  // other threads' file creation inherits (29/50 concurrent mkdirs came out 0600); runtime
  it("bindPrivate binds inside a 0700 staging dir, leaves the socket 0600, and never touches the umask", () => {
    const dir = join(root, "s");
    mkdirSync(dir, { mode: 0o755 });
    const previous = process.umask(0);
    try {
      const open = Bun.listen({ unix: join(dir, "open.sock"), socket: { data() {} } });
      const openMode = mode(join(dir, "open.sock"));
      open.stop(true);
      let seen = { stageMode: -1, umask: -1 };
      const path = join(dir, "bus.sock");
      const priv = bindPrivate(path, (at) => {
        const l = Bun.listen({ unix: at, socket: { data() {} } });
        seen = { stageMode: mode(dirname(at)), umask: process.umask() };
        return l;
      });
      try {
        expect({ openMode, ...seen, finalMode: mode(path), staged: existsSync(join(dir, ".s")) }).toEqual({
          openMode: 0o777,
          stageMode: 0o700,
          umask: 0,
          finalMode: 0o600,
          staged: false,
        });
      } finally {
        priv.stop(true);
      }
    } finally {
      process.umask(previous);
    }
  });

  // admits: a crashed daemon's PID, recycled to a live process that is not eris bus run, keeps every
  // later start refused bus-already-running for good; PID reuse is runtime state
  it("reclaims a lock whose live holder is not eris bus run, and starts", async () => {
    const other = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    try {
      const lock = join(home, ".eris", "bus.lock");
      mkdirSync(lock, { recursive: true });
      writeFileSync(join(lock, "pid"), `${other.pid}\n`);
      const bus = await startConnected();
      expect(readFileSync(join(lock, "pid"), "utf8").trim()).toBe(String(process.pid));
      expect(existsSync(bus.socketPath)).toBe(true);
      expect(readdirSync(join(home, ".eris")).filter((f) => f.startsWith("bus.lock.")).length).toBe(0);
    } finally {
      other.kill("SIGKILL");
    }
  });

  // admits: a reclaim that moves aside a contender's fresh lock (published between reading the stale
  // PID and the rename) lets two daemons hold the directory; an interleaving of two processes
  it("puts back a lock a contender published between the stale read and the move", async () => {
    const stale = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    const contender = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    try {
      const lock = join(home, ".eris", "bus.lock");
      mkdirSync(lock, { recursive: true });
      writeFileSync(join(lock, "pid"), `${stale.pid}\n`);
      // The contender breaks the stale lock and publishes its own (a new directory) while this
      // daemon judges the holder.
      const isBusHolder = (pid: number): boolean => {
        if (pid === stale.pid) {
          rmSync(lock, { recursive: true, force: true });
          mkdirSync(lock);
          writeFileSync(join(lock, "pid"), `${contender.pid}\n`);
        }
        return pid === contender.pid;
      };
      const err = await refusal({ isBusHolder });
      expect(String(err.slug)).toBe("bus-already-running");
      expect(readFileSync(join(lock, "pid"), "utf8").trim()).toBe(String(contender.pid));
      expect(readdirSync(join(home, ".eris")).filter((f) => f.startsWith("bus.lock.")).length).toBe(0);
    } finally {
      stale.kill("SIGKILL");
      contender.kill("SIGKILL");
    }
  });

  // admits: several daemons starting at once over a recycled-PID lock (a session fan-out after a
  // crash) each move the lock aside and more than one wins it (12/25 rounds of 6 had 2-3 winners),
  // so a second daemon unlinks the first's socket; an interleaving of processes
  it("lets exactly one of six concurrent starters reclaim a recycled-PID lock, every round", async () => {
    const mod = join(import.meta.dir, "..", "plugins", "bus", "daemon.ts");
    const dir = join(home, ".eris");
    const contend = `
      const [mod, dir, foreign, at] = process.argv.slice(1);
      const { takeLock } = await import(mod);
      const Effect = await import("effect/Effect");
      await Bun.sleep(Math.max(0, Number(at) - Date.now()));
      const r = await Effect.runPromise(Effect.result(takeLock(dir, (pid) => pid !== Number(foreign))));
      console.log(r._tag === "Success" ? "WON" : "LOST");
      await Bun.sleep(1500);
    `;
    const rounds: number[] = [];
    for (let round = 0; round < 6; round++) {
      const foreign = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      try {
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(join(dir, "bus.lock"), { recursive: true, mode: 0o700 });
        writeFileSync(join(dir, "bus.lock", "pid"), `${foreign.pid}\n`);
        const at = String(Date.now() + 700);
        const procs = Array.from({ length: 6 }, () =>
          Bun.spawn(["bun", "-e", contend, mod, dir, String(foreign.pid), at], { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" }),
        );
        const outs = await Promise.all(procs.map(async (p) => (await new Response(p.stdout).text()).trim()));
        rounds.push(outs.filter((o) => o === "WON").length);
      } finally {
        foreign.kill("SIGKILL");
      }
    }
    expect(rounds).toEqual([1, 1, 1, 1, 1, 1]);
  }, 60_000);

  // admits: a live daemon whose lock the replace cannot read as its own (or whose ps failed) is
  // not asked to hand over, and the new daemon unlinks its live socket; runtime
  it("replace asks a daemon answering on the socket to hand over even when the lock does not name it", async () => {
    const bus = await startConnected({ handoverDeadlineMs: 50 });
    const other = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    try {
      writeFileSync(join(home, ".eris", "bus.lock", "pid"), `${other.pid}\n`);
      const replaced = await Effect.runPromise(replaceBus({ paths: busPaths(join(home, ".eris")), warn: () => {}, deadlineMs: 2000 }));
      expect(replaced).toEqual({ kind: "released", pid: process.pid, how: "handover" });
      await bus.handedOver;
      expect(logs.lines("bus.handover_started").length).toBe(1);
    } finally {
      other.kill("SIGKILL");
    }
  });

  // admits: integration: an ack per stored event returns the hub's write storm; the frame
  // count over time is a runtime property of the daemon and the hub socket
  it("sends at most 5 acks for a burst of 50 events, and the cursor still reaches the head", async () => {
    await startConnected();
    for (let n = 1; n <= 50; n++) hub.push(busEnvelope(n));
    await hub.until(() => hub.cursor() === 50, "the burst acked");
    expect(hub.acks.length).toBeLessThanOrEqual(5);
    expect(hub.acks.at(-1)).toBe(50);
  });

  // admits: integration: a clean stop that drops the pending ack leaves the cursor behind, so every
  // restart replays; the order of the last frame and the close is runtime
  it("flushes the pending ack on stop", async () => {
    const bus = await startConnected({ ackDebounceMs: 60_000 });
    const a = await attach(bus, 901);
    await subscribe(bus, [901], "linear:issue:*");
    hub.push(busEnvelope(1, ["linear:issue:ABC-1"]));
    expect((await a.next()).id).toBe(1);
    expect(hub.acks).toEqual([]);
    await bus.stop();
    await hub.until(() => hub.cursor() === 1, "the ack flushed by stop");
    expect(hub.acks).toEqual([1]);
  });

  // admits: integration: a handover that keeps debouncing loses its ack when the new daemon's connect
  // replaces the socket; socket replacement is runtime
  it("flushes at a handover and acks at once while handing over", async () => {
    const bus = await startConnected({ ackDebounceMs: 60_000 });
    const a = await attach(bus, 902);
    await subscribe(bus, [902], "linear:issue:*");
    hub.push(busEnvelope(1, ["linear:issue:ABC-1"]));
    expect((await a.next()).id).toBe(1);
    expect(hub.acks).toEqual([]);
    await call(bus, { op: "handover" });
    await hub.until(() => hub.cursor() === 1, "the ack flushed by the handover");
    hub.push(busEnvelope(2));
    await hub.until(() => hub.cursor() === 2, "an ack sent at once while handing over");
    expect(hub.acks).toEqual([1, 2]);
  });

  // admits: integration: after a floor skip the stored rows above the floor wait out the debounce, so
  // a drop in that window strands the cursor below them; the hub exchange is runtime
  it("flushes at once past a skipped floor", async () => {
    await startConnected({ ackDebounceMs: 60_000 });
    hub.push(busEnvelope(1), { deliver: false });
    hub.prune(1);
    hub.push(busEnvelope(2));
    hub.push(busEnvelope(3));
    await hub.until(() => hub.cursor() === 3, "the floor and the stored rows above it acked");
    expect(hub.acks).toEqual([1, 3]);
  });

  // admits: retention prunes up to an ack the hub never confirmed; the socket drops, the reconnect
  // replays the pruned seq, and a session that already handled it gets it again; a socket's lifecycle
  // is runtime
  it("prunes only up to the hub-confirmed cursor, so an acked event is never re-delivered after a reconnect", async () => {
    const bus = await startConnected({ retention: { keep: 0, maxAgeMs: 0, every: 1 } });
    const a = await attach(bus, 701);
    await subscribe(bus, [701], "linear:issue:*");
    hub.dropAcks = true;
    const one = hub.push(busEnvelope(1, ["linear:issue:ABC-1"]));
    expect((await a.next()).id).toBe(one);
    expect(await call(bus, { op: "ack", ancestry: [701], id: one })).toEqual({ op: "acked", id: one, state: "handled" });
    for (let n = 2; n <= 4; n++) hub.push(busEnvelope(n, ["gh:pr:o/r#1"]));
    await hub.until(() => hub.acks.includes(4), "the daemon acking 4 (dropped)");
    hub.dropAcks = false;
    const before = logs.lines("bus.connected").length;
    hub.drop();
    await logs.until("bus.connected", before + 1);
    hub.push(busEnvelope(5, ["linear:issue:ABC-1"]));
    expect((await a.next()).id).toBe(5);
    // The hub's cursor moves before its confirmation reaches the daemon, so the prune has run only once the daemon logs it.
    const deadline = Date.now() + WAIT_MS;
    while (!logs.lines("bus.acked").some((l) => l.cursor === 5)) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for bus.acked cursor 5; log:\n${logs.text()}`);
      await new Promise((r) => setTimeout(r, 10));
    }
    const db = new Database(join(home, ".eris", "bus.sqlite"), { readonly: true });
    try {
      const kept = db.query<{ seq: number }, []>("SELECT seq FROM events ORDER BY seq").all().map((r) => r.seq);
      expect(kept).toEqual([5]);
    } finally {
      db.close();
    }
  });

  // admits: a home whose socket path passes sun_path binds a truncated path or fails with a raw
  // errno instead of a slugged refusal; the length is a runtime property of HOME
  it("refuses a socket path over 103 bytes with bus-socket-path and touches nothing", async () => {
    home = join(root, "h".repeat(100));
    const err = await refusal();
    expect({ slug: String(err.slug), exitCode: err.exitCode }).toEqual({ slug: "bus-socket-path", exitCode: 3 });
    expect(existsSync(home)).toBe(false);
    expect(hub.upgrades).toHaveLength(0);
  });

  // admits: a bus.sqlite a newer eris migrated, or one whose machine id is mangled, crashes `bus run`
  // with a raw stack instead of a slugged refusal, or leaves the home lock held; the file's content is runtime
  it.each([
    ["a schema a newer eris wrote", "schema", "99", "bus-store-version"],
    ["an unreadable machine id", "machine_id", "not a machine id!", "bus-store-corrupt"],
  ])("refuses %s with a slug and releases the lock", async (_label, key, value, slug) => {
    const db = join(home, ".eris", "bus.sqlite");
    mkdirSync(join(home, ".eris"), { recursive: true });
    const seed = new Database(db, { create: true, strict: true });
    seed.run("CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    seed.run("INSERT INTO meta (k, v) VALUES (?, ?)", [key, value]);
    seed.close();

    const err = await refusal();
    expect({ slug: String(err.slug), exitCode: err.exitCode }).toEqual({ slug, exitCode: 3 });
    expect(err.what).toContain(db);
    // The lock is released: a retry meets the same refusal, not bus-already-running.
    expect(String((await refusal()).slug)).toBe(slug);
    expect(hub.upgrades).toHaveLength(0);
  });

  // admits: an unwritable ~/.eris surfaces Hera's raw lock-acquire-failed (no ERRORS heading, a fix
  // naming a command that does not exist) instead of a bus slug; directory permissions are runtime
  it("refuses an unwritable ~/.eris with bus-lock-failed", async () => {
    const dir = join(home, ".eris");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o500);
    try {
      const err = await refusal();
      expect({ slug: String(err.slug), exitCode: err.exitCode }).toEqual({ slug: "bus-lock-failed", exitCode: 3 });
      expect(err.what).toContain(dir);
      expect(hub.upgrades).toHaveLength(0);
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  // admits: a file where ~/.eris should be crashes `bus run` with cli-internal-error instead of the
  // documented bus-lock-failed; the home's shape is runtime
  it("refuses a file in place of ~/.eris with bus-lock-failed", async () => {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, ".eris"), "not a directory");
    const err = await refusal();
    expect({ slug: String(err.slug), exitCode: err.exitCode }).toEqual({ slug: "bus-lock-failed", exitCode: 3 });
    expect(hub.upgrades).toHaveLength(0);
  });

  // admits: a gateway that refuses the upgrade logs the same line as a dropped socket, so an
  // operator cannot tell a refusal from an outage (a 401/403 stops instead)
  it("logs bus.connect_failed, not bus.disconnected, when the upgrade never opens", async () => {
    const refusing = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("no", { status: 503 }) });
    try {
      const bus = await start({ login: { url: `http://127.0.0.1:${refusing.port}`, token: TOKEN } });
      await logs.until("bus.connect_failed", 2);
      expect(logs.lines("bus.disconnected")).toHaveLength(0);
      expect(logs.lines("bus.connected")).toHaveLength(0);
      expect(logs.text()).toContain("bus.connect_failed");
      expect(logs.text()).not.toContain(TOKEN);
      await bus.stop();
      running.splice(running.indexOf(bus), 1);
    } finally {
      refusing.stop(true);
    }
  });

  describe("a refused hub upgrade", () => {
    const PROBLEM = (status: number, code: string): Response =>
      new Response(JSON.stringify({ type: `urn:hera:error:${code}`, title: "refused", status, code }), {
        status,
        headers: { "content-type": "application/problem+json" },
      });

    /** A gateway that refuses every connect with `answer`, counting the requests it saw. */
    async function refusing(answer: () => Response | Promise<Response>) {
      const seen = { requests: 0 };
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => {
          seen.requests += 1;
          return answer();
        },
      });
      return { server, seen, login: { url: `http://127.0.0.1:${server.port}`, token: TOKEN } };
    }

    async function stopped(bus: BusHandle): Promise<void> {
      await bus.stop();
      running.splice(running.indexOf(bus), 1);
    }

    // admits: a 403 scope_denied is read as a plain 1006 and retried every backoff, so an operator
    // sees a reconnect loop and never the refusal
    it("stops after a 401/403, logs its status and problem code, and reports it in status", async () => {
      for (const [status, code] of [[403, "scope_denied"], [401, "invalid_token"]] as const) {
        const gateway = await refusing(() => PROBLEM(status, code));
        try {
          const before = logs.lines("bus.hub_refused").length;
          const bus = await start({ login: gateway.login });
          await logs.until("bus.hub_refused", before + 1);
          await Bun.sleep(150);
          expect(gateway.seen.requests).toBe(2);
          const line = logs.lines("bus.hub_refused").at(-1)!;
          expect(line).toMatchObject({ status, problem_code: code });
          expect(String(line["fix"])).toContain("eris login");
          expect(String(line["fix"])).toContain("eris bus run --replace");
          const reply = await call(bus, { op: "status" });
          expect(reply).toMatchObject({ op: "status", hub: "refused", hub_refusal: { status, code } });
          expect(JSON.stringify(reply) + logs.text()).not.toContain(TOKEN);
          await stopped(bus);
        } finally {
          gateway.server.stop(true);
        }
      }
    });

    // admits: a refusal whose body is not problem+json is reported with a made-up or raw-text code
    it("reports a 403 with no problem body by status alone, never echoing the body", async () => {
      const gateway = await refusing(() => new Response(`secret-looking ${TOKEN}`, { status: 403 }));
      try {
        const bus = await start({ login: gateway.login });
        await logs.until("bus.hub_refused");
        const line = logs.lines("bus.hub_refused").at(-1)!;
        expect(line["status"]).toBe(403);
        expect("problem_code" in line).toBe(false);
        const reply = await call(bus, { op: "status" });
        expect(reply).toMatchObject({ hub: "refused", hub_refusal: { status: 403 } });
        expect("code" in (reply as { hub_refusal: object }).hub_refusal).toBe(false);
        expect(logs.text()).not.toContain(TOKEN);
        await stopped(bus);
      } finally {
        gateway.server.stop(true);
      }
    });

    // admits: stopping on every refusal would strand a machine on a transient 402, 429 or 503
    it("keeps reconnecting on 402, 429 and 503, logging the status", async () => {
      for (const [status, code] of [[402, "entitlement_lapsed"], [429, "rate_limited"], [503, "bus_unavailable"]] as const) {
        const gateway = await refusing(() => PROBLEM(status, code));
        try {
          const before = logs.lines("bus.connect_failed").length;
          const bus = await start({ login: gateway.login });
          await logs.until("bus.connect_failed", before + 2);
          expect(logs.lines("bus.connect_failed").at(-1)).toMatchObject({ status, problem_code: code });
          expect(logs.lines("bus.hub_refused")).toHaveLength(0);
          expect(await call(bus, { op: "status" })).toMatchObject({ hub: "connecting" });
          await stopped(bus);
        } finally {
          gateway.server.stop(true);
        }
      }
    });

    // admits: an unreachable host is mistaken for a refusal and the machine stops trying
    it("keeps reconnecting when nothing answers the probe", async () => {
      const gateway = await refusing(() => PROBLEM(403, "scope_denied"));
      const login = gateway.login;
      gateway.server.stop(true);
      const before = logs.lines("bus.connect_failed").length;
      const bus = await start({ login });
      await logs.until("bus.connect_failed", before + 2);
      expect("status" in logs.lines("bus.connect_failed").at(-1)!).toBe(false);
      expect(logs.lines("bus.hub_refused")).toHaveLength(0);
      await stopped(bus);
    });

    // admits: stop() during a probe lets a late 403 mark a stopped hub refused or reschedule a connect
    it("applies nothing from a probe that resolves after stop()", async () => {
      const gateway = await refusing(async () => {
        await Bun.sleep(250);
        return PROBLEM(403, "scope_denied");
      });
      try {
        const bus = await start({ login: gateway.login });
        await Bun.sleep(100);
        await stopped(bus);
        const seen = gateway.seen.requests;
        await Bun.sleep(400);
        expect(logs.lines("bus.hub_refused")).toHaveLength(0);
        expect(gateway.seen.requests).toBe(seen);
      } finally {
        gateway.server.stop(true);
      }
    });

    // admits: integration: a refused hub link (401/403) never reconnects, yet subscribe, pending and unwatch stayed
    // silent for the first liveness bound and then claimed a reconnect past it; the reply content is daemon clock state.
    it("marks subscribe, pending and unwatch replies hub_terminal at once after a 403 refusal, even past livenessBoundMs", async () => {
      const gateway = await refusing(() => PROBLEM(403, "scope_denied"));
      try {
        let clockMs = 1_700_000_000_000;
        const before = logs.lines("bus.hub_refused").length;
        const bus = await start({
          login: gateway.login,
          now: () => new Date(clockMs),
          pingIntervalMs: 60_000,
          livenessBoundMs: 1_000,
        });
        await logs.until("bus.hub_refused", before + 1);
        await attach(bus, 955);

        expect(await subscribe(bus, [955], "linear:issue:ABC-1")).toEqual({
          op: "subscribed",
          pid: 955,
          pattern: "linear:issue:ABC-1",
          hub_terminal: "refused",
        });
        expect(await call(bus, { op: "pending", ancestry: [955] })).toEqual({
          op: "pending",
          events: [],
          more: 0,
          hub_terminal: "refused",
        });
        expect(await call(bus, { op: "unwatch", ancestry: [955], pattern: "linear:issue:ABC-1" })).toEqual({
          op: "unwatched",
          pid: 955,
          removed: ["linear:issue:ABC-1"],
          hub_terminal: "refused",
        });

        clockMs += 60_000;
        expect(await subscribe(bus, [955], "linear:issue:ABC-2")).toEqual({
          op: "subscribed",
          pid: 955,
          pattern: "linear:issue:ABC-2",
          hub_terminal: "refused",
        });
        expect(await call(bus, { op: "pending", ancestry: [955] })).toEqual({
          op: "pending",
          events: [],
          more: 0,
          hub_terminal: "refused",
        });
        expect(await call(bus, { op: "unwatch", ancestry: [955], all: true })).toEqual({
          op: "unwatched",
          pid: 955,
          removed: ["linear:issue:ABC-2"],
          hub_terminal: "refused",
        });
        await stopped(bus);
      } finally {
        gateway.server.stop(true);
      }
    });
  });

  // admits: stop leaves the socket, the lock or a pending reconnect behind, so the next `bus run`
  // is refused or a stopped daemon reconnects; teardown order is runtime
  it("stops by closing the hub 1000, removing the socket and the lock, and cancelling a reconnect", async () => {
    const first = await startConnected();
    await first.stop();
    running.splice(running.indexOf(first), 1);
    expect(hub.closes).toEqual([1000]);
    expect(existsSync(first.socketPath)).toBe(false);

    const second = await startConnected();
    hub.drop();
    await logs.until("bus.disconnected");
    await second.stop();
    running.splice(running.indexOf(second), 1);
    await Bun.sleep(30);
    expect(hub.upgrades).toHaveLength(2);
    expect(existsSync(second.socketPath)).toBe(false);
  });

  // admits: status misreports who is running (a stale build, a dead hub link, a session's patterns)
  // so a stray daemon stays invisible; the facts are runtime state
  it("answers status with its identity, its hub state and each session's patterns", async () => {
    const bus = await startConnected();
    await attach(bus, 811);
    await subscribe(bus, [811], "linear:issue:ABC-1");
    await subscribe(bus, [811], "gh:pr:*");
    const reply = await call(bus, { op: "status" });
    expect(reply).toMatchObject({ op: "status", pid: process.pid, ...IDENTITY, hub: "connected", sessions: [{ pid: 811, patterns: ["linear:issue:ABC-1", "gh:pr:*"] }] });
    hub.drop();
    await logs.until("bus.disconnected");
    expect(await call(bus, { op: "status" })).toMatchObject({ hub: "connecting" });
  });

  // admits: a handover leaves a window with no hub socket (events in it arrive only by a later
  // replay, out of order), loses stored events, or drops a session's patterns; the ordering of two
  // daemons and a WebSocket is runtime
  it("hands over make-before-break: no hub gap, stored events and patterns carried to the new daemon", async () => {
    const first = await startConnected({ isAlive: () => true });
    const session = await attach(first, 821);
    await subscribe(first, [821], "linear:issue:ABC-1");
    hub.push(busEnvelope(1));
    expect((await session.next()).id).toBe(1);

    expect(await call(first, { op: "handover" })).toEqual({ op: "handing_over", pid: process.pid });
    await session.session.closed;
    expect(existsSync(first.socketPath)).toBe(false);
    expect(existsSync(join(home, ".eris", "bus.lock"))).toBe(false);
    // The old daemon still holds the hub socket: what the hub pushes now is stored and acked.
    hub.push(busEnvelope(2, ["linear:issue:ABC-1"]));
    await hub.until(() => hub.cursor() === 2, "the handing-over daemon acking seq 2");

    const second = await startConnected({ isAlive: () => true });
    await first.handedOver;
    expect(logs.lines("bus.handed_over").map((l) => l.outcome)).toEqual(["closed"]);
    expect(hub.closes).toEqual([1000]);
    expect(hub.hellos.at(-1)).toEqual({ seq_head: 2, cursor: 2, floor: 0 });

    const again = await attach(second, 821);
    expect([(await again.next()).id, (await again.next()).id]).toEqual([1, 2]);
    hub.push(busEnvelope(3, ["linear:issue:ABC-1"]));
    expect((await again.next()).id).toBe(3);
    await hub.until(() => hub.cursor() === 3, "the new daemon acking seq 3");
    expect(logs.lines("bus.gap")).toEqual([]);
  });

  // admits: a handover whose successor never connects leaves the old daemon holding a hub socket
  // (and the process) forever; the deadline is runtime
  it("stops a handover at its deadline when no new daemon replaces it", async () => {
    const first = await startConnected({ handoverDeadlineMs: 50 });
    expect(await call(first, { op: "handover" })).toMatchObject({ op: "handing_over" });
    expect(await call(first, { op: "status" }).catch((e: Error) => e.message)).toContain("not_running");
    await first.handedOver;
    expect(logs.lines("bus.handover_timeout")).toHaveLength(1);
    expect(logs.lines("bus.handed_over").map((l) => l.outcome)).toEqual(["deadline"]);
    expect(hub.closes).toEqual([1000]);
  });

  // admits: a handing-over daemon whose held hub socket goes half-open reconnects through the
  // liveness path and takes the hub socket back from its successor; liveness vs release is runtime
  // timer ordering
  it("does not reconnect a released hub socket that goes silent", async () => {
    const first = await startConnected({ pingIntervalMs: 15, livenessBoundMs: 50, handoverDeadlineMs: 5_000 });
    expect(await call(first, { op: "handover" })).toMatchObject({ op: "handing_over" });
    hub.stall();
    await first.handedOver;
    expect(logs.lines("bus.handed_over").map((l) => l.outcome)).toEqual(["closed"]);
    expect(logs.lines("bus.hub_lost")).toHaveLength(0);
    expect(hub.upgrades).toHaveLength(1);
  });

  // admits: subscriptions die with a daemon restart (every channel re-attaches empty), outlive the
  // session that made them, or pile up for dead PIDs; session lifetimes are runtime
  it("keeps a session's patterns across a restart, drops them with the session, and prunes dead PIDs", async () => {
    const alive = new Set([831, 832]);
    const opts = { isAlive: (pid: number) => alive.has(pid) };
    const first = await startConnected(opts);
    await attach(first, 831);
    await subscribe(first, [831], "linear:issue:ABC-1");
    const leaving = await attach(first, 832);
    await subscribe(first, [832], "linear:issue:ABC-2");
    leaving.session.close();
    await logs.until("bus.session_detached");
    await first.stop();
    running.splice(running.indexOf(first), 1);

    const second = await startConnected(opts);
    await attach(second, 831);
    await attach(second, 832);
    expect(await call(second, { op: "status" })).toMatchObject({
      sessions: [
        { pid: 831, patterns: ["linear:issue:ABC-1"] },
        { pid: 832, patterns: [] },
      ],
    });
    await second.stop();
    running.splice(running.indexOf(second), 1);

    alive.delete(831);
    const third = await startConnected(opts);
    expect(logs.lines("bus.sessions_pruned").at(-1)).toMatchObject({ count: 1 });
    await attach(third, 831);
    expect(await call(third, { op: "status" })).toMatchObject({ sessions: [{ pid: 831, patterns: [] }] });
  });

  // admits: a session's kept patterns outlive the restore window, so a PID reused hours later
  // silently inherits an old session's subscriptions and its catch-up
  it("restores kept patterns only within the restore window after a start", async () => {
    let now = Date.parse("2026-11-07T00:00:00Z");
    const opts = { isAlive: () => true, now: () => new Date(now) };
    const first = await startConnected(opts);
    await attach(first, 841);
    await subscribe(first, [841], "linear:issue:ABC-1");
    await first.stop();
    running.splice(running.indexOf(first), 1);

    const second = await startConnected(opts);
    now += 11 * 60_000;
    await attach(second, 841);
    expect(await call(second, { op: "status" })).toMatchObject({ sessions: [{ pid: 841, patterns: [] }] });
  });

  // admits: a half-open hub WebSocket (TCP ESTABLISHED, no frames, no pong, no close frame) sits
  // silent for hours without reconnecting; socket liveness across time is runtime state
  it("detects a half-open hub socket with no close frame, logs bus.hub_lost, reconnects and delivers events", async () => {
    const bus = await startConnected({ pingIntervalMs: 15, livenessBoundMs: 50 });
    const session = await attach(bus, 951);
    await subscribe(bus, [951], "linear:issue:*");
    hub.push(busEnvelope(1));
    expect((await session.next()).id).toBe(1);
    await hub.until(() => hub.cursor() === 1, "cursor 1");

    // Freeze the open TCP connection in place: no frames, no pong, and no close frame.
    hub.stall();
    await logs.until("bus.hub_lost", 1);
    await logs.until("bus.connected", 2);

    const lost = logs.lines("bus.hub_lost");
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({ attempt: 0, retry_ms: 10 });
    expect(typeof lost[0]?.silent_ms).toBe("number");
    expect(logs.lines("bus.disconnected")).toHaveLength(0);
    expect(hub.upgrades).toHaveLength(2);

    hub.push(busEnvelope(2));
    expect((await session.next()).id).toBe(2);
    await hub.until(() => hub.cursor() === 2, "cursor 2 after half-open recovery");
  });

  // admits: a liveness timer that ignores pong frames disconnects an idle but healthy link every
  // livenessBoundMs; whether pong resets the deadline is runtime event ordering
  it("keeps an idle hub socket connected across liveness bounds while pong frames arrive", async () => {
    // The bound is wide so a loaded runner's scheduling gap between pongs stays far below it; the
    // wait is on pongs received plus elapsed time, so the socket provably outlives 1.5 bounds.
    const livenessBoundMs = 400;
    const bus = await startConnected({ pingIntervalMs: 20, livenessBoundMs });
    const session = await attach(bus, 952);
    await subscribe(bus, [952], "linear:issue:*");
    const startedAt = performance.now();
    await hub.until(
      () => hub.pings.length >= 4 && performance.now() - startedAt > livenessBoundMs * 1.5,
      "pongs kept arriving past 1.5 liveness bounds",
    );

    expect(logs.lines("bus.hub_lost")).toHaveLength(0);
    expect(logs.lines("bus.disconnected")).toHaveLength(0);
    expect(hub.upgrades).toHaveLength(1);
    expect(await call(bus, { op: "pending", ancestry: [952] })).toEqual({ op: "pending", events: [], more: 0 });
  });

  // admits: pending and subscribe look identical on a dead hub link and a quiet healthy link, so a
  // session cannot tell 'no events' from 'dead link'; staleness is runtime clock state
  it("marks pending and subscribe replies with stale_ms when the hub link is older than the liveness bound, and clears it on reconnect", async () => {
    let clockMs = 1_700_000_000_000;
    const bus = await startConnected({
      now: () => new Date(clockMs),
      pingIntervalMs: 60_000,
      livenessBoundMs: 1_000,
    });
    const session = await attach(bus, 953);
    expect(await subscribe(bus, [953], "linear:issue:ABC-1")).toEqual({
      op: "subscribed",
      pid: 953,
      pattern: "linear:issue:ABC-1",
    });

    // Advance past the 1000 ms bound with no hub frames or pongs.
    clockMs += 2_500;
    expect(await subscribe(bus, [953], "linear:issue:ABC-2")).toEqual({
      op: "subscribed",
      pid: 953,
      pattern: "linear:issue:ABC-2",
      stale_ms: 2_500,
    });
    expect(await call(bus, { op: "pending", ancestry: [953] })).toEqual({
      op: "pending",
      events: [],
      more: 0,
      stale_ms: 2_500,
    });

    // Once a new frame arrives from the hub, lastFrameAt refreshes and stale_ms clears.
    hub.push(busEnvelope(1));
    expect((await session.next()).id).toBe(1);
    expect(await call(bus, { op: "pending", ancestry: [953] })).toEqual({
      op: "pending",
      events: [{ id: 1, envelope: busEnvelope(1) }],
      more: 0,
    });
  });

  // admits: integration: after a terminal hub state the daemon never reconnects, yet subscribe and pending stayed silent for the
  // first liveness bound and then claimed a reconnect; the reply content is daemon runtime state.
  it("marks subscribe and pending replies hub_terminal at once after an unsubscribe, never with stale_ms", async () => {
    let clockMs = 1_700_000_000_000;
    const bus = await startConnected({ now: () => new Date(clockMs), pingIntervalMs: 60_000, livenessBoundMs: 1_000 });
    await attach(bus, 954);
    hub.unsubscribe();
    await logs.until("bus.hub_unsubscribed");
    expect(await subscribe(bus, [954], "linear:issue:ABC-1")).toEqual({
      op: "subscribed",
      pid: 954,
      pattern: "linear:issue:ABC-1",
      hub_terminal: "unsubscribed",
    });
    expect(await call(bus, { op: "pending", ancestry: [954] })).toEqual({ op: "pending", events: [], more: 0, hub_terminal: "unsubscribed" });
    expect(await call(bus, { op: "unwatch", ancestry: [954], pattern: "linear:issue:ABC-1" })).toEqual({
      op: "unwatched",
      pid: 954,
      removed: ["linear:issue:ABC-1"],
      hub_terminal: "unsubscribed",
    });

    clockMs += 60_000;
    expect(await subscribe(bus, [954], "linear:issue:ABC-2")).toEqual({
      op: "subscribed",
      pid: 954,
      pattern: "linear:issue:ABC-2",
      hub_terminal: "unsubscribed",
    });
    expect(await call(bus, { op: "pending", ancestry: [954] })).toEqual({ op: "pending", events: [], more: 0, hub_terminal: "unsubscribed" });
    expect(await call(bus, { op: "unwatch", ancestry: [954], all: true })).toEqual({
      op: "unwatched",
      pid: 954,
      removed: ["linear:issue:ABC-2"],
      hub_terminal: "unsubscribed",
    });
  });

  // admits: [integration] a connection that re-attaches as another session leaves the old session's patterns and acks
  // live in bus.sqlite, or a same-ref re-attach drops them, so later attaches inherit stale rows or lose state;
  // persisted rows are only visible through a real daemon and its sqlite
  it("a connection re-attaching as another session drops the previous session's patterns and acks", async () => {
    const bus = await startConnected();
    const lines: string[] = [];
    const conn = await Bun.connect({
      unix: bus.socketPath,
      socket: {
        data(_socket, chunk) {
          lines.push(chunk.toString());
        },
      },
    });
    const waitForCount = async (needle: string, target: number): Promise<void> => {
      const deadline = Date.now() + WAIT_MS;
      while (lines.join("").split("\n").filter((l) => l.includes(needle)).length < target) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${target}x ${needle}`);
        await Bun.sleep(5);
      }
    };
    const sent = async (pid: number): Promise<void> => {
      const before = lines.join("").split("\n").filter((l) => l.includes('"attached"')).length;
      conn.write(`${JSON.stringify({ op: "attach", pid })}\n`);
      await waitForCount('"attached"', before + 1);
    };
    await sent(301);
    await subscribe(bus, [301], "linear:issue:*");
    hub.push(busEnvelope(1));
    await waitForCount('"id":1', 1);
    expect(await call(bus, { op: "ack", ancestry: [301], id: 1 })).toEqual({ op: "acked", id: 1, state: "handled" });

    // Same-ref re-attach on the same connection keeps 301's persisted pattern and ack.
    await sent(301);
    hub.push(busEnvelope(2));
    await waitForCount('"id":2', 1);
    expect(lines.join("").split("\n").filter((l) => l.includes('"id":1')).length).toBe(1);

    await sent(302);
    conn.end();

    const again = await attach(bus, 301);
    // Positive: the session is live and subscribable. Absence: it inherited no pattern, so no catch-up.
    expect(await call(bus, { op: "pending", ancestry: [301] })).toEqual({ op: "pending", events: [], more: 0 });
    await subscribe(bus, [301], "linear:issue:*");
    expect((await again.next()).id).toBe(1);
    expect((await again.next()).id).toBe(2);
  });
});

describe("channel bindings and the Claude wake bridge", () => {
  const CC = "abcdefab-06cc-4a51-9a6e-0b5f1c0d2e3f";
  type ClaudeCall = { readonly argv: readonly string[]; readonly cwd: string | undefined };

  /** A `claude` stand-in: `agents --json` lists nothing (every session parked); a resume is recorded. */
  function claudeFake(): { readonly runner: NonNullable<StartBusOptions["claudeRunner"]>; readonly calls: ClaudeCall[] } {
    const calls: ClaudeCall[] = [];
    return {
      calls,
      runner: {
        async run(argv, opts) {
          calls.push({ argv: [...argv], cwd: opts.cwd });
          const stdout = argv[1] === "agents" ? "[]" : `note: woke session ${CC.slice(0, 8)}\n`;
          return { kind: "ok", code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) };
        },
      },
    };
  }
  const resumes = (calls: readonly ClaudeCall[]) => calls.filter((c) => c.argv[1] === "--bg");
  const channelEvent = (c_seq: number, delivery: "queue" | "steer" | "context", session = CC) =>
    JSON.stringify({
      t: "channel_event",
      c_seq,
      session,
      from: "operator",
      sent_at: "2026-11-18T10:00:00.000Z",
      message: { channel: "bus-channel@1", kind: "agent.nudge", to: `session:${session}`, delivery, body: `frame ${c_seq}` },
    });
  const attaches = () => hub.memberFrames.filter((f) => f.t === "session_attach" && f.session === CC);
  const bind = (bus: BusHandle, extra: Partial<Extract<LocalRequest, { op: "channel_bind" }>> = {}) =>
    call(bus, { op: "channel_bind", session: CC, runtime: "claude-code", cwd: "/work/repo", ...extra });

  // admits: integration: the hub forgets a session whose socket closed and never replays a channel message; without the re-attach on open every wake after a reconnect is lost
  it("attaches a bound session on the hub and again after the hub socket drops", async () => {
    const bus = await startConnected({ claudeRunner: claudeFake().runner });
    expect(await bind(bus)).toEqual({ op: "channel_bound", session: CC });
    await hub.until(() => attaches().length === 1, "first session_attach");
    expect(attaches()[0]).toEqual({ t: "session_attach", session: CC, runtime: "claude-code" });
    hub.drop();
    await hub.until(() => attaches().length === 2, "re-attach after reconnect");
  });

  // admits: integration: hub frame → store → waker across the real daemon; a context frame or a repeat c_seq must never resume (a repeat resume forks a copy)
  it("wakes a bound claude-code session once per new waking frame, never on context", async () => {
    const claude = claudeFake();
    const bus = await startConnected({ claudeRunner: claude.runner });
    await bind(bus);
    await hub.until(() => attaches().length === 1, "attach");
    hub.sendRaw(channelEvent(1, "context"));
    hub.sendRaw(channelEvent(2, "queue"));
    hub.sendRaw(channelEvent(2, "queue"));
    await logs.until("bus.wake_resumed");
    expect(resumes(claude.calls).map((c) => [c.argv[3], c.cwd])).toEqual([[CC, "/work/repo"]]);
    expect(logs.lines("bus.channel_frame").length).toBe(2);
    const pending = await call(bus, { op: "channel_pending", session: CC, filter: "wakes" });
    expect(pending.op === "channel_pending" ? pending.frames.map((f) => f.c_seq) : pending).toEqual([2]);
  });

  // admits: integration: extends the context-frame case above to the shape `eris bus duck` publishes (kind duck.context on a repo: subject); a Claude Code hook reads it once through `pending --new` and the claude runner is never called (0 wake turns)
  it("stores a duck.context frame, lists it once for a hook and never resumes the session", async () => {
    const claude = claudeFake();
    const bus = await startConnected({ claudeRunner: claude.runner });
    await bind(bus);
    await hub.until(() => attaches().length === 1, "attach");
    hub.sendRaw(
      JSON.stringify({
        t: "channel_event",
        c_seq: 7,
        session: CC,
        from: "operator",
        sent_at: "2026-11-23T10:00:00.000Z",
        message: { channel: "bus-channel@1", kind: "duck.context", to: "repo:acme/app", delivery: "context", body: "Duck announcement: x\nexpires 2026-11-23T14:00:00Z\ny" },
      }),
    );
    await logs.until("bus.channel_frame");
    const first = await call(bus, { op: "channel_pending", session: CC, filter: "new" });
    expect(first.op === "channel_pending" ? first.frames.map((f) => f.c_seq) : first).toEqual([7]);
    expect(await call(bus, { op: "channel_pending", session: CC, filter: "new" })).toEqual({ op: "channel_pending", frames: [], more: 0 });
    expect(resumes(claude.calls)).toEqual([]);
  });

  // admits: integration: the push contract: a bind naming an attached local session gets each new frame on that session's connection
  it("pushes a frame to the local session the bind named", async () => {
    const bus = await startConnected({ claudeRunner: claudeFake().runner });
    const lines: string[] = [];
    const socket = await Bun.connect({
      unix: bus.socketPath,
      socket: { data: (_s, chunk) => void lines.push(...chunk.toString().split("\n").filter((l) => l !== "")) },
    });
    socket.write(`${JSON.stringify({ op: "attach", pid: 4401, session_key: "ses_push" })}\n`);
    await logs.until("bus.session_attached");
    await bind(bus, { session: "ses_push", runtime: "opencode", ancestry: [4401], session_key: "ses_push" });
    hub.sendRaw(channelEvent(3, "steer", "ses_push"));
    await logs.until("bus.channel_frame");
    for (const until = Date.now() + WAIT_MS; !lines.some((l) => l.includes('"channel_event"')) && Date.now() < until; ) await Bun.sleep(10);
    const pushed = JSON.parse(lines.find((l) => l.includes('"channel_event"')) ?? "{}") as { op: string; c_seq: number };
    expect([pushed.op, pushed.c_seq]).toEqual(["channel_event", 3]);
    socket.end();
  });

  // admits: integration: the hub ack is advisory, so a closed hub socket must not stop the local mark (the Stop hook reads it)
  it("marks a frame handled with the hub down, and refuses an unbound session", async () => {
    const bus = await startConnected({ claudeRunner: claudeFake().runner });
    await bind(bus);
    hub.sendRaw(channelEvent(4, "queue"));
    await logs.until("bus.channel_frame");
    hub.refuseUpgrade = 503;
    hub.drop();
    expect(await call(bus, { op: "channel_ack", session: CC, c_seqs: [4, 99] })).toEqual({ op: "channel_acked", handled: 1, already: 0, unknown: [99] });
    expect(await call(bus, { op: "channel_pending", session: CC, filter: "wakes" })).toEqual({ op: "channel_pending", frames: [], more: 0 });
    expect(await call(bus, { op: "channel_pending", session: "11111111-2222-4333-8444-555555555555", filter: "all" })).toEqual({ op: "error", code: "unbound" });
  });

  // admits: boundary-io: a short or non-UUID claude-code session id opens a picker in a forked copy; the daemon must refuse to bind it
  it("refuses a claude-code bind whose session is not a full uuid", async () => {
    const bus = await startConnected({ claudeRunner: claudeFake().runner });
    expect(await call(bus, { op: "channel_bind", session: "abcdefab", runtime: "claude-code" })).toEqual({ op: "error", code: "bad_request" });
  });

  /** A roster the hub pushes; `tracks` says whether its entries carry `last_active_at` (a hub that tracks activity). */
  const rosterFrame = (tracks: boolean) =>
    JSON.stringify({
      t: "roster",
      sessions: [{ session: CC, runtime: "claude-code", caller_session: null, state: "idle", attached_at: "2026-11-25T10:00:00.000Z", ...(tracks ? { last_active_at: "2026-11-25T10:00:00.000Z" } : {}) }],
    });
  const attachesOf = (session: string) => hub.memberFrames.filter((f) => f.t === "session_attach" && f.session === session);
  /** Wait until the daemon holds a roster from the live connection, so a frame sent before it was read. */
  const rosterHeld = async (bus: BusHandle): Promise<void> => {
    for (const until = Date.now() + WAIT_MS; Date.now() < until; await Bun.sleep(10)) {
      const reply = await call(bus, { op: "roster" });
      if (reply.op === "roster" && reply.sessions !== null) return;
    }
    throw new Error("the daemon never held a roster");
  };

  // admits: integration: a finished session's binding was re-announced on every reconnect for 24 h (the roster's zombies), and a live one lost its activity time to the reconnect; a Claude Code binding must survive its process (a parked session is woken by resume) even when its channel bind named that process; only the daemon's reconnect path, its store and the hub socket together show all three
  it("a reconnect drops a dead-PID binding and re-attaches a live one with its last_active_at", async () => {
    const DEAD = 4402;
    const bus = await startConnected({ claudeRunner: claudeFake().runner, isAlive: (pid) => pid !== DEAD });
    await attach(bus, 4401, "ses_live");
    await attach(bus, DEAD, "ses_dead");
    const before = new Date().toISOString();
    await bind(bus, { session: "ses_live", runtime: "opencode", ancestry: [4401], session_key: "ses_live" });
    await bind(bus, { session: "ses_dead", runtime: "opencode", ancestry: [DEAD], session_key: "ses_dead" });
    await attach(bus, DEAD);
    await bind(bus, { ancestry: [DEAD] });
    const after = new Date().toISOString();
    hub.sendRaw(rosterFrame(true));
    await rosterHeld(bus);
    const deadBefore = attachesOf("ses_dead").length;
    const mark = hub.memberFrames.length;
    hub.drop();
    await logs.until("bus.connected", 2);
    hub.sendRaw(rosterFrame(true));
    const reattached = () => hub.memberFrames.slice(mark).filter((f) => f.t === "session_attach" && f.session === "ses_live" && "last_active_at" in f);
    await hub.until(() => reattached().length > 0, "a stamped re-attach of the live binding");
    const stamped = reattached()[0] as { last_active_at: string };
    expect(stamped.last_active_at >= before && stamped.last_active_at <= after).toBe(true);
    expect(attachesOf("ses_dead").length).toBe(deadBefore);
    expect(hub.memberFrames.slice(mark).some((f) => f.t === "session_attach" && f.session === CC)).toBe(true);
    expect(logs.lines("bus.channel_pruned").map((l) => [l.session, l.pid])).toEqual([["ses_dead", DEAD]]);
    expect(await call(bus, { op: "channel_pending", session: "ses_dead", filter: "all" })).toEqual({ op: "error", code: "unbound" });
  });

  // admits: integration: the Claude Code hook binds every prompt with no --agent or --lane, which wiped a registered agent:tpm on the next prompt; only the daemon's bind path and the attach the hub receives show it
  it("a plain bind keeps a registered agent and lane", async () => {
    const bus = await startConnected({ claudeRunner: claudeFake().runner });
    await bind(bus, { agent: "tpm", lane: "bus" });
    await bind(bus);
    await hub.until(() => attaches().length === 2, "two attaches");
    expect(attaches()[1]).toEqual({ t: "session_attach", session: CC, runtime: "claude-code", agent: "tpm", lane: "bus" });
  });

  // admits: integration: an old hub refuses a session_attach carrying last_active_at (bad_frame) and drops the session, so a new daemon must send it only on a connection whose roster carried the key; the capability is per connection and runtime, which no type sees
  it("an attach omits last_active_at until the hub's roster carries it", async () => {
    const bus = await startConnected({ claudeRunner: claudeFake().runner });
    await bind(bus);
    hub.sendRaw(rosterFrame(false));
    await rosterHeld(bus);
    await bind(bus);
    await hub.until(() => attaches().length === 2, "the second attach");
    expect(attaches().every((f) => !("last_active_at" in f))).toBe(true);
    hub.sendRaw(rosterFrame(true));
    await hub.until(() => attaches().length === 3, "the re-sent attach once the hub tracks activity");
    expect(attaches()[2]).toMatchObject({ t: "session_attach", session: CC, runtime: "claude-code" });
    expect(typeof attaches()[2]?.last_active_at).toBe("string");
  });

  // admits: integration: closing a dead-PID opencode-channels socket while the hub WS stays open left zombie channel_bindings attached on the hub and silently parked waking frames with surfaced_at=NULL; spans unix socket close, liveness check, SQLite store and hub WS session_detach
  it("prunes and detaches a dead-PID binding on push socket close without waiting for hub reconnect", async () => {
    const DEAD = 44501;
    let alive = true;
    const bus = await startConnected({ claudeRunner: claudeFake().runner, isAlive: (pid) => (pid === DEAD ? alive : true) });
    const pushSock = await attach(bus, DEAD, "opencode-channels");
    await bind(bus, { session: "ses_zombie", runtime: "opencode", ancestry: [DEAD], session_key: "opencode-channels" });
    await hub.until(() => attachesOf("ses_zombie").length === 1, "initial attach");

    alive = false;
    pushSock.session.close();

    await hub.until(() => hub.memberFrames.some((f) => f.t === "session_detach" && f.session === "ses_zombie"), "session_detach on close");
    await logs.until("bus.channel_pruned");
    expect(logs.lines("bus.channel_pruned").map((l) => [l.session, l.pid])).toEqual([["ses_zombie", DEAD]]);
    expect(await call(bus, { op: "channel_pending", session: "ses_zombie", filter: "all" })).toEqual({ op: "error", code: "unbound" });

    // A frame arriving afterward must not be parked in bus.sqlite.
    hub.sendRaw(channelEvent(1134, "queue", "ses_zombie"));
    await Bun.sleep(50);
    expect(logs.lines("bus.channel_frame")).toEqual([]);
    const st = await call(bus, { op: "status" });
    expect(st.op === "status" ? st.channel_sessions : st).toEqual([]);
  });

  // admits: integration: graceful shutdown closes opencode-channels slightly before the PID exits, and a new PID may take over one session while another is abandoned; claude-code and paused bindings must survive the same dead PID; spans onClose recheck timer, re-bind PID takeover and handoff/claude exemptions
  it("rechecks a still-exiting PID after push close, sparing re-bound, claude-code and paused bindings", async () => {
    const OLD = 44502;
    const NEW = 44503;
    const deadPids = new Set<number>();
    const bus = await startConnected({
      claudeRunner: claudeFake().runner,
      isAlive: (pid) => !deadPids.has(pid),
      channelCloseRecheckMs: 40,
    });
    const oldPush = await attach(bus, OLD, "opencode-channels");
    const newPush = await attach(bus, NEW, "opencode-channels");
    const claudeSock = await attach(bus, OLD);
    await bind(bus, { session: "ses_abandoned", runtime: "opencode", ancestry: [OLD], session_key: "opencode-channels" });
    await bind(bus, { session: "ses_rebound", runtime: "opencode", ancestry: [OLD], session_key: "opencode-channels" });
    await bind(bus, { session: "ses_paused", runtime: "opencode", ancestry: [OLD], session_key: "opencode-channels" });
    await bind(bus, { ancestry: [OLD] }); // CC (claude-code, pid: null)
    await call(bus, { op: "session_pause", session: "ses_paused" });
    // New server takes over ses_rebound before old server exits.
    await bind(bus, { session: "ses_rebound", runtime: "opencode", ancestry: [NEW], session_key: "opencode-channels" });

    // Old server closes its sockets while PID OLD is still alive, then finishes exiting 10 ms later.
    oldPush.session.close();
    claudeSock.session.close();
    await logs.until("bus.session_detached", 2);
    expect(hub.memberFrames.some((f) => f.t === "session_detach")).toBe(false);
    deadPids.add(OLD);

    await hub.until(() => hub.memberFrames.some((f) => f.t === "session_detach" && f.session === "ses_abandoned"), "delayed session_detach");
    expect(hub.memberFrames.filter((f) => f.t === "session_detach").map((f) => f.session)).toEqual(["ses_abandoned"]);
    expect(logs.lines("bus.channel_pruned").map((l) => [l.session, l.pid])).toEqual([["ses_abandoned", OLD]]);
    expect(await call(bus, { op: "channel_pending", session: "ses_abandoned", filter: "all" })).toEqual({ op: "error", code: "unbound" });

    const st = await call(bus, { op: "status" });
    if (st.op !== "status") throw new Error(`expected status, got ${st.op}`);
    const bySession = new Map((st.channel_sessions ?? []).map((c) => [c.session, [c.pid, c.push_live]]));
    expect([...bySession.entries()].sort(([a], [b]) => a.localeCompare(b))).toEqual([
      [CC, [null, false]],
      ["ses_paused", [OLD, false]],
      ["ses_rebound", [NEW, true]],
    ]);
    newPush.session.close();
  });

  // admits: integration: a dead-PID binding whose push socket already disconnected (before the recheck or after a daemon restart) must be pruned immediately on an inbound frame (never parking surfaced_at=NULL) or on the periodic sweep
  it("prunes dead-PID bindings on inbound channel frame and on periodic sweep without parking frames", async () => {
    const DEAD_FRAME = 44504;
    const DEAD_SWEEP = 44505;
    const deadPids = new Set<number>();
    const bus = await startConnected({
      claudeRunner: claudeFake().runner,
      isAlive: (pid) => !deadPids.has(pid),
      channelCloseRecheckMs: 60_000,
      channelSweepIntervalMs: 120,
    });
    const s1 = await attach(bus, DEAD_FRAME, "opencode-channels");
    const s2 = await attach(bus, DEAD_SWEEP, "opencode-channels");
    await bind(bus, { session: "ses_frame_dead", runtime: "opencode", ancestry: [DEAD_FRAME], session_key: "opencode-channels" });
    await bind(bus, { session: "ses_sweep_dead", runtime: "opencode", ancestry: [DEAD_SWEEP], session_key: "opencode-channels" });
    await hub.until(() => attachesOf("ses_sweep_dead").length === 1, "both attached");

    // Both sockets close while PIDs are still alive (long closeRecheck won't fire during this test).
    s1.session.close();
    s2.session.close();
    await logs.until("bus.session_detached", 2);

    // First PID dies and a waking frame arrives before the sweep: onChannelFrame prunes immediately instead of parking.
    deadPids.add(DEAD_FRAME);
    hub.sendRaw(channelEvent(1201, "queue", "ses_frame_dead"));
    await hub.until(() => hub.memberFrames.some((f) => f.t === "session_detach" && f.session === "ses_frame_dead"), "frame-triggered detach");
    expect(logs.lines("bus.channel_frame")).toEqual([]);

    // Second PID dies with no frame arriving: the periodic sweep prunes and detaches it.
    deadPids.add(DEAD_SWEEP);
    await hub.until(() => hub.memberFrames.some((f) => f.t === "session_detach" && f.session === "ses_sweep_dead"), "sweep-triggered detach");
    expect(logs.lines("bus.channel_pruned").map((l) => [l.session, l.pid])).toEqual([
      ["ses_frame_dead", DEAD_FRAME],
      ["ses_sweep_dead", DEAD_SWEEP],
    ]);
  });

  const ONEOFF = "bbbbbbbb-06cc-4a51-9a6e-0b5f1c0d2e3f";
  const IDLE = 1_000;

  // admits: integration: a one-off `claude -p` session binds once through the hook and is never seen again, so it held a roster slot for 24 h; only the daemon's sweep, its store and the hub socket show the slot is freed (session_detach) and the stored row gone
  it("detaches a hook-bound one-off session with no subscription once it has sat idle", async () => {
    let clockMs = 1_700_000_000_000;
    const bus = await startConnected({ now: () => new Date(clockMs), claudeRunner: claudeFake().runner, oneOffIdleMs: IDLE, channelSweepIntervalMs: 50 });
    await bind(bus, { session: ONEOFF });
    await hub.until(() => attachesOf(ONEOFF).length === 1, "attach");
    expect(hub.memberFrames.some((f) => f.t === "session_detach" && f.session === ONEOFF)).toBe(false);
    clockMs += IDLE + 1;
    await hub.until(() => hub.memberFrames.some((f) => f.t === "session_detach" && f.session === ONEOFF), "detach of the idle one-off");
    expect(logs.lines("bus.channel_pruned").map((l) => [l.session, l.pid])).toEqual([[ONEOFF, null]]);
    expect(await call(bus, { op: "channel_pending", session: ONEOFF, filter: "all" })).toEqual({ op: "error", code: "unbound" });
  });

  // admits: integration: a finished loop session carries a caller_session and held a roster slot for 24 h, and a running loop whose only activity is the hook's pending read must not be pruned with it; only the sweep, the store and the hub socket show which slot is freed
  it("detaches an idle identified session, keeping one that still reads pending and a registered agent", async () => {
    let clockMs = 1_700_000_000_000;
    const RUNNING = "cccccccc-06cc-4a51-9a6e-0b5f1c0d2e3f";
    const bus = await startConnected({ now: () => new Date(clockMs), claudeRunner: claudeFake().runner, oneOffIdleMs: IDLE, identifiedIdleMs: IDLE * 4, channelSweepIntervalMs: 20 });
    await bind(bus, { agent: "tpm" });
    await bind(bus, { session: ONEOFF, caller_session: CC, issue: "ABC-1" });
    await bind(bus, { session: RUNNING, caller_session: CC });
    clockMs += IDLE * 2;
    await call(bus, { op: "channel_pending", session: RUNNING, filter: "new" });
    await Bun.sleep(80);
    expect(logs.lines("bus.channel_pruned")).toEqual([]);
    clockMs += IDLE * 3;
    await hub.until(() => hub.memberFrames.some((f) => f.t === "session_detach" && f.session === ONEOFF), "detach of the finished loop session");
    expect(logs.lines("bus.channel_pruned").map((l) => [l.session, l.reason])).toEqual([[ONEOFF, "idle_identified"]]);
  });

  const MANY = Array.from({ length: 40 }, (_, i) => `dddddddd-06cc-4a51-9a6e-${String(i).padStart(12, "0")}`);
  const bindMany = async (bus: BusHandle): Promise<void> => {
    for (const session of MANY) await bind(bus, { session });
    await hub.until(() => hub.attached().length === MANY.length, "all attached");
  };
  const rosterOf = (sessions: readonly string[]) =>
    JSON.stringify({
      t: "roster",
      sessions: sessions.map((session) => ({ session, runtime: "claude-code", caller_session: null, state: "idle", attached_at: "2099-01-01T00:00:00.000Z", last_active_at: "2099-01-01T00:00:00.000Z" })),
    });

  // admits: integration: the first roster after a reconnect re-sent every attach, 2N frames per connect; only the daemon's open wave against a hub socket counts them
  it("sends one attach per binding on a reconnect whose roster is already current", async () => {
    const bus = await startConnected({ claudeRunner: claudeFake().runner });
    await bindMany(bus);
    const mark = hub.memberFrames.length;
    const sent = () => hub.memberFrames.slice(mark).filter((f) => f.t === "session_attach");
    hub.drop();
    await logs.until("bus.connected", 2);
    hub.sendRaw(rosterOf(MANY));
    await hub.until(() => sent().length === MANY.length, "every binding re-attached");
    await Bun.sleep(100);
    expect(sent().length).toBe(MANY.length);
  });

  // admits: integration: a full roster answered each attach with bad_frame while the daemon kept sending the rest; only the wave, its hold and the retry against a hub socket show the stop and what is sent again
  it("stops the attach wave on bad_frame and retries only what the roster lacks", async () => {
    const bus = await startConnected({ claudeRunner: claudeFake().runner, attachBackoffMs: 300 });
    await bindMany(bus);
    const mark = hub.memberFrames.length;
    const sent = () => hub.memberFrames.slice(mark).filter((f) => f.t === "session_attach").map((f) => f.session as string);
    hub.drop();
    await logs.until("bus.connected", 2);
    await hub.until(() => sent().length === 1, "the first attach alone");
    hub.sendRaw(JSON.stringify({ t: "error", code: "bad_frame" }));
    await logs.until("bus.attach_backoff");
    const [first] = sent();
    hub.sendRaw(rosterOf([first as string]));
    await Bun.sleep(150);
    expect(sent()).toEqual([first as string]);
    await hub.until(() => sent().length === 2, "the retry's first attach");
    hub.sendRaw(rosterOf(sent()));
    await hub.until(() => sent().length === MANY.length, "the rest");
    expect(new Set(sent()).size).toBe(MANY.length);
  });

  // admits: integration: a retry wave after bad_frame could receive a roster for an already-listed session and blast 16-frame batches into a full hub, and bus.hub_error carried only code; only the daemon wave, backoff timer, roster handler and log sink show the unlisted single probe and diagnostic fields
  it("probes one unlisted session after bad_frame before resuming batches and logs attach context on hub_error", async () => {
    const bus = await startConnected({ claudeRunner: claudeFake().runner, attachBackoffMs: 250 });
    await bindMany(bus);
    const mark = hub.memberFrames.length;
    const sent = () => hub.memberFrames.slice(mark).filter((f) => f.t === "session_attach").map((f) => f.session as string);
    hub.drop();
    await logs.until("bus.connected", 2);
    await hub.until(() => sent().length === 1, "the first attach alone");
    const [first] = sent();
    hub.sendRaw(JSON.stringify({ t: "error", code: "bad_frame" }));
    await logs.until("bus.attach_backoff");
    expect(logs.lines("bus.hub_error").at(-1)).toMatchObject({
      code: "bad_frame",
      last_attach_session: first,
      last_attach_runtime: "claude-code",
      last_attach_listed: false,
      roster_count: null,
      wave_remaining: MANY.length - 1,
      attach_holds: 0,
    });
    hub.sendRaw(rosterOf([first as string]));
    await hub.until(() => sent().length === 2, "the retry's single unlisted probe");
    const probe = sent()[1] as string;
    expect(probe).not.toBe(first);
    hub.sendRaw(rosterOf([first as string]));
    await Bun.sleep(150);
    expect(sent()).toEqual([first as string, probe]);
    hub.sendRaw(rosterOf([first as string, probe]));
    await hub.until(() => sent().length === MANY.length, "batching resumed once probe is listed");
    expect(new Set(sent()).size).toBe(MANY.length);
  });

  // admits: integration: opencode sessions share a long-lived server PID so pruneIdle skipped disconnected idle rows for 24 h; only the sweep, live push socket map, PID liveness and hub detach show only push=off unregistered rows are freed
  it("detaches an idle push=off opencode binding with a live PID while keeping push=live and registered ones", async () => {
    let clockMs = 1_700_000_000_000;
    const livePid = process.pid;
    const bus = await startConnected({
      now: () => new Date(clockMs),
      claudeRunner: claudeFake().runner,
      oneOffIdleMs: IDLE,
      identifiedIdleMs: IDLE * 4,
      channelSweepIntervalMs: 20,
      isAlive: (pid) => pid === livePid,
    });
    const connectPush = async (session: string, extra: Partial<Extract<LocalRequest, { op: "channel_bind" }>> = {}) => {
      const sock = await Bun.connect({ unix: bus.socketPath, socket: { data: () => {} } });
      sock.write(`${JSON.stringify({ op: "attach", pid: livePid, session_key: session })}\n`);
      return { sock, bind: () => bind(bus, { session, runtime: "opencode", ancestry: [livePid], session_key: session, ...extra }) };
    };
    const live = await connectPush("ses_oc_live", { repo: "acme/app" });
    await logs.until("bus.session_attached", 1);
    await live.bind();
    const agent = await connectPush("ses_oc_agent", { agent: "tpm", repo: "acme/app" });
    await logs.until("bus.session_attached", 2);
    await agent.bind();
    const idle = await connectPush("ses_oc_idle", { repo: "acme/app" });
    await logs.until("bus.session_attached", 3);
    await idle.bind();
    agent.sock.end();
    idle.sock.end();
    await logs.until("bus.session_detached", 2);
    clockMs += IDLE * 4 + 1;
    await hub.until(() => hub.memberFrames.some((f) => f.t === "session_detach" && f.session === "ses_oc_idle"), "detach of idle push=off opencode binding");
    expect(logs.lines("bus.channel_pruned").map((l) => [l.session, l.pid, l.reason])).toEqual([["ses_oc_idle", livePid, "idle_identified"]]);
    expect(hub.memberFrames.some((f) => f.t === "session_detach" && (f.session === "ses_oc_live" || f.session === "ses_oc_agent"))).toBe(false);
    live.sock.end();
  });

  // admits: integration: a parked session that subscribed must stay attached and still be woken by resume, which is why hook binds are exempt from the PID sweep; the idle prune must tell it from a one-off, and only the daemon's sweep plus the waker show both
  it("keeps a parked session that holds a subscription attached and wakeable while a one-off beside it is detached", async () => {
    let clockMs = 1_700_000_000_000;
    const fake = claudeFake();
    const bus = await startConnected({ now: () => new Date(clockMs), claudeRunner: fake.runner, oneOffIdleMs: IDLE, channelSweepIntervalMs: 50 });
    await bind(bus);
    await bind(bus, { session: ONEOFF });
    expect((await call(bus, { op: "channel_subscribe", session: CC, patterns: ["agent:tpm"] })).op).toBe("channel_subscribed");
    await hub.until(() => attachesOf(ONEOFF).length === 1, "attach");
    clockMs += IDLE + 1;
    await hub.until(() => hub.memberFrames.some((f) => f.t === "session_detach" && f.session === ONEOFF), "one-off detached");
    expect(hub.memberFrames.some((f) => f.t === "session_detach" && f.session === CC)).toBe(false);
    hub.sendRaw(channelEvent(1301, "queue"));
    await logs.until("bus.wake_resumed");
    expect(resumes(fake.calls).map((c) => c.argv[3])).toEqual([CC]);
  });

  // admits: integration: sessions an older build leaked sit in bus.sqlite and were re-attached on every start; only a restart over a real store shows them dropped without a manual step and never attached again
  it("drops bindings an older build left behind when the daemon starts", async () => {
    let clockMs = 1_700_000_000_000;
    const first = await startConnected({ now: () => new Date(clockMs), claudeRunner: claudeFake().runner, oneOffIdleMs: IDLE, channelSweepIntervalMs: 60_000 });
    await bind(first, { session: ONEOFF });
    await bind(first, { agent: "tpm" });
    await first.stop();
    clockMs += IDLE + 1;
    const before = attachesOf(ONEOFF).length;
    const second = await startConnected({ now: () => new Date(clockMs), claudeRunner: claudeFake().runner, oneOffIdleMs: IDLE, channelSweepIntervalMs: 60_000 });
    await hub.until(() => attaches().length >= 2, "the registered session re-attached");
    expect(attachesOf(ONEOFF).length).toBe(before);
    expect(await call(second, { op: "channel_pending", session: ONEOFF, filter: "all" })).toEqual({ op: "error", code: "unbound" });
    expect(logs.lines("bus.channel_pruned").map((l) => l.session)).toEqual([ONEOFF]);
  });

  // admits: integration: a `--replace` handover overlaps two sockets of one machine, so the hub keeps the old socket's rows; the new daemon pruned the leaked bindings before it connected and never detached them, which left the org roster full. Only two daemons, one store and a hub that keeps a replaced socket's rows show it
  it("detaches bindings pruned at start from a hub that kept them across a handover", async () => {
    let clockMs = 1_700_000_000_000;
    const opts = { now: () => new Date(clockMs), claudeRunner: claudeFake().runner, oneOffIdleMs: IDLE, channelSweepIntervalMs: 60_000 };
    const first = await startConnected(opts);
    await bind(first, { session: ONEOFF });
    await bind(first, { agent: "tpm" });
    await hub.until(() => hub.attached().length === 2, "both attached");
    clockMs += IDLE + 1;
    expect(await call(first, { op: "handover" })).toMatchObject({ op: "handing_over" });
    await startConnected(opts);
    await first.handedOver;
    await hub.until(() => !hub.attached().includes(ONEOFF), "the leaked row gone from the hub");
    expect(hub.attached()).toEqual([CC]);
  });

  // admits: integration: a detach written to a half-open socket (a laptop waking from sleep) is lost while the hub still holds the row, and the reconnect replaces that socket, so the row stays for good; only the sweep, the liveness timer, a reconnect and the hub's rows show it is sent again, that a session bound again meanwhile keeps its slot, and that a roster without the row ends it
  it("sends a lost detach again on reconnect until a roster no longer lists the session", async () => {
    const BACK = "cccccccc-06cc-4a51-9a6e-0b5f1c0d2e3f";
    let clockMs = 1_700_000_000_000;
    const bus = await startConnected({
      now: () => new Date(clockMs),
      claudeRunner: claudeFake().runner,
      oneOffIdleMs: IDLE,
      channelSweepIntervalMs: 20,
      pingIntervalMs: 15,
      livenessBoundMs: 200,
    });
    await bind(bus, { agent: "tpm" });
    await bind(bus, { session: ONEOFF });
    await bind(bus, { session: BACK });
    await hub.until(() => hub.attached().length === 3, "all attached");
    const detaches = () => hub.memberFrames.filter((f) => f.t === "session_detach").map((f) => f.session);

    hub.missCloses = true;
    hub.refuseUpgrade = 503;
    hub.stall();
    clockMs += IDLE + 1;
    await logs.until("bus.channel_pruned", 2);
    await bind(bus, { session: BACK });
    await logs.until("bus.hub_lost");
    expect(hub.attached()).toEqual([CC, ONEOFF, BACK].sort());
    hub.refuseUpgrade = null;
    await logs.until("bus.connected", 2);
    await hub.until(() => !hub.attached().includes(ONEOFF), "the lost detach sent again");
    expect(hub.attached()).toEqual([CC, BACK].sort());
    expect(detaches()).toEqual([ONEOFF]);

    hub.sendRaw(rosterFrame(false));
    await rosterHeld(bus);
    hub.missCloses = false;
    const attachedBefore = attaches().length;
    hub.drop();
    await hub.until(() => attaches().length > attachedBefore, "re-attach after the roster");
    expect(detaches()).toEqual([ONEOFF]);
  });

  // admits: integration: status() must distinguish live push connections from disconnected/parked bindings and count only unsurfaced unhandled wakes; spans SessionTable live socket state and SQLite channel_frames
  it("status reports pid, push_live and unshown_wakes across live, disconnected and drained states", async () => {
    const LIVE = 44506;
    const bus = await startConnected({ claudeRunner: claudeFake().runner, isAlive: () => true });
    const sock = await attach(bus, LIVE, "opencode-channels");
    await bind(bus, { session: "ses_reach", runtime: "opencode", ancestry: [LIVE], session_key: "opencode-channels" });
    await bind(bus); // CC (claude-code, hook-bound only)

    const statusBySession = async () => {
      const st = await call(bus, { op: "status" });
      if (st.op !== "status") throw new Error(`expected status, got ${st.op}`);
      return Object.fromEntries((st.channel_sessions ?? []).map((c) => [c.session, c]));
    };

    expect(await statusBySession()).toEqual({
      ses_reach: { session: "ses_reach", runtime: "opencode", pid: LIVE, push_live: true, unshown_wakes: 0 },
      [CC]: { session: CC, runtime: "claude-code", pid: null, push_live: false, unshown_wakes: 0 },
    });

    // A waking frame pushed over a live connection is surfaced immediately -> unshown_wakes stays 0.
    hub.sendRaw(channelEvent(1, "queue", "ses_reach"));
    await logs.until("bus.channel_frame", 1);
    expect(await statusBySession()).toEqual({
      ses_reach: { session: "ses_reach", runtime: "opencode", pid: LIVE, push_live: true, unshown_wakes: 0 },
      [CC]: { session: CC, runtime: "claude-code", pid: null, push_live: false, unshown_wakes: 0 },
    });

    // Socket closes while PID stays alive -> push_live flips false; waking frames park (context does not).
    sock.session.close();
    await logs.until("bus.session_detached");
    hub.sendRaw(channelEvent(2, "context", "ses_reach"));
    hub.sendRaw(channelEvent(3, "queue", "ses_reach"));
    hub.sendRaw(channelEvent(4, "steer", "ses_reach"));
    await logs.until("bus.channel_frame", 4);
    expect(await statusBySession()).toEqual({
      ses_reach: { session: "ses_reach", runtime: "opencode", pid: LIVE, push_live: false, unshown_wakes: 2 },
      [CC]: { session: CC, runtime: "claude-code", pid: null, push_live: false, unshown_wakes: 0 },
    });

    // Acking c3 drops unshown_wakes to 1; surfacing c4 via pending --new drops it to 0.
    await call(bus, { op: "channel_ack", session: "ses_reach", c_seqs: [3] });
    expect((await statusBySession()).ses_reach?.unshown_wakes).toBe(1);
    await call(bus, { op: "channel_pending", session: "ses_reach", filter: "new" });
    expect((await statusBySession()).ses_reach?.unshown_wakes).toBe(0);
  });
});

// The oracle is what `eris bus send` prints and which of the hub's two doors saw the message.
describe("channel publish over the daemon socket", () => {
  /** Run `eris bus send --id <id>` against the test's bus directory and login. */
  async function send(id: string, env: Record<string, string> = {}) {
    const shell = capture();
    const ctx = { ...shell.ctx, env: { ...shell.ctx.env, ...env } } as VerbContext;
    const status = runBusSend(["--to", "session:ses_a", "--id", id, "hello"], ctx);
    return { status, out: shell.out, err: shell.err };
  }
  const socketPublishes = () => hub.memberFrames.filter((f) => f.t === "publish");
  /** Wait for the daemon's `nth` publish frame, then answer it as the hub does. */
  async function answer(nth: number, frame: Record<string, unknown>): Promise<void> {
    await hub.until(() => socketPublishes().length >= nth, `publish frame ${nth}`);
    hub.sendRaw(JSON.stringify(frame));
  }

  // admits: integration: a connected daemon's publish still costs an HTTP call, drops the ack flag, or prints another line than HTTP does; only the two processes' wire shows it
  it("sends one publish with ack over the socket and prints the hub's c_seq and delivered, a repeat id as 0", async () => {
    await startConnected();
    const first = await send("pub-1");
    await answer(1, { t: "published", id: "pub-1", c_seq: 42, delivered: 2 });
    expect([await first.status, first.out()]).toEqual([0, "42\t2\n"]);
    const repeat = await send("pub-1");
    await answer(2, { t: "published", id: "pub-1", c_seq: 0, delivered: 0 });
    expect([await repeat.status, repeat.out()]).toEqual([0, "0\t0\n"]);
    expect(repeat.err()).toContain("already taken");
    expect(socketPublishes()[0]).toEqual({ t: "publish", id: "pub-1", ack: true, message: { channel: "bus-channel@1", kind: "agent.nudge", to: "session:ses_a", delivery: "queue", body: "hello", reply_to: null } });
    expect(hub.httpPublishes).toEqual([]);
  });

  // admits: integration: a hub refusal reported from the socket (or swallowed) instead of the gateway's answer, losing the slug and exit status scripts read
  it("takes a refused publish to HTTP under the same id and reports the gateway's refusal", async () => {
    await startConnected();
    hub.httpAnswer = () => new Response(JSON.stringify({ status: 403, code: "scope_denied" }), { status: 403, headers: { "content-type": "application/problem+json" } });
    const sent = await send("pub-2");
    await answer(1, { t: "error", code: "scope_denied", ref: "pub-2" });
    expect(await sent.status).toBe(3);
    expect(sent.err()).toContain("slug: bus-send-forbidden");
    expect(hub.httpPublishes.map((p) => p.id)).toEqual(["pub-2"]);
  });

  // admits: integration: an older hub's ref-less bad_frame leaves the send waiting out its deadline or failing, and every later send pays for another bad frame
  it("falls back when the hub refuses ack as bad_frame, and skips the socket until it reconnects", async () => {
    await startConnected();
    const first = await send("pub-3");
    await answer(1, { t: "error", code: "bad_frame" });
    expect([await first.status, first.out()]).toEqual([0, "7\t1\n"]);
    const second = await send("pub-4");
    expect(await second.status).toBe(0);
    expect(socketPublishes()).toHaveLength(1);
    expect(hub.httpPublishes.map((p) => p.id)).toEqual(["pub-3", "pub-4"]);
  });

  // admits: integration: a silent or dropped hub leaves the send hanging or exiting non-zero though HTTP would have taken it
  it("falls back when the hub never answers, or drops the socket mid-publish", async () => {
    await startConnected({ publishAnswerMs: 50 });
    const silent = await send("pub-5");
    expect([await silent.status, silent.out()]).toEqual([0, "7\t1\n"]);
    const dropped = await send("pub-6");
    await hub.until(() => socketPublishes().length >= 2, "publish frame 2");
    hub.drop();
    expect(await dropped.status).toBe(0);
    expect(hub.httpPublishes.map((p) => p.id)).toEqual(["pub-5", "pub-6"]);
  });

  // admits: integration: a send under another token is published with the daemon's authority; only the hub's two doors show which credential carried it
  it("never publishes another login's message on the daemon's socket, and sends without a daemon over HTTP", async () => {
    const alone = await send("pub-7");
    expect(await alone.status).toBe(0);
    await startConnected();
    const other = await send("pub-8", { ERIS_YAKS_TOKEN: `sib_test_${crypto.randomUUID().replaceAll("-", "")}` });
    expect(await other.status).toBe(0);
    expect(socketPublishes()).toEqual([]);
    expect(hub.httpPublishes.map((p) => p.id)).toEqual(["pub-7", "pub-8"]);
  });
});
