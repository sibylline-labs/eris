/**
 * The direct sandbox transport against a loopback hub fixture whose
 * lease behaviour is written from the hub's behaviour (a lease socket gets no `hello`,
 * no cursor row, no envelope push and no roster; a revoke closes it 1008), not from this client.
 * What a caller sees is the oracle: the frames and upgrade the hub received, the process's stdout,
 * stderr and the directory it ran against.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { directConfig, directMachineId, openDirect, selectTransport } from "../plugins/bus/direct";
import type { DirectLink } from "../plugins/bus/direct";
import { createBusLog } from "../plugins/bus/log-events";
import { connectHub } from "../plugins/bus/hub";
import { sandbox } from "./helpers/blackbox";
import { startBusHub } from "./helpers/bus-hub";
import type { BusHub } from "./helpers/bus-hub";

setDefaultTimeout(60_000);

const LEASE = `obl_01J0Z3NDEKTSV4RRFFQ69G5FAV_${"a".repeat(43)}`;
const SESSION = { id: "worker-1", runtime: "sdk", issue: "ABC-5030" } as const;
const NUDGE = { channel: "bus-channel@1", kind: "agent.nudge", to: "session:worker-1", delivery: "queue", body: "hello" };

let hub: BusHub;
let lines: string[];
let links: DirectLink[];
let scratch: string;

const log = () => createBusLog((line) => lines.push(line));
const open = (extra: Partial<Parameters<typeof openDirect>[0]> = {}): DirectLink => {
  const link = openDirect({
    config: { url: hub.url, lease: LEASE },
    session: SESSION,
    patterns: ["session:worker-1", "issue:ABC-5030"],
    log: log(),
    backoff: () => 10,
    ...extra,
  });
  if (link === null) throw new Error("session refused");
  links.push(link);
  return link;
};
/** Poll for a condition the client sets (the fixture only wakes on hub-side socket events). */
const eventually = async (predicate: () => boolean, label: string, timeoutMs = 3000): Promise<void> => {
  const end = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(10);
  }
};
const slug = async (env: Record<string, string>): Promise<string | undefined> => {
  const r = await Effect.runPromise(Effect.result(directConfig(env)));
  return Result.isFailure(r) ? r.failure.slug : undefined;
};

beforeEach(() => {
  hub = startBusHub();
  lines = [];
  links = [];
  scratch = mkdtempSync(join(tmpdir(), "eris-bus-direct-"));
});
afterEach(async () => {
  await Promise.all(links.map((l) => l.stop()));
  hub.stop();
  rmSync(scratch, { recursive: true, force: true });
});

describe("transport selection", () => {
  // admits: a sandbox with a lease and no daemon silently takes the daemon path, or a typo'd
  // ERIS_BUS_DIRECT silently selects a transport; the table is the spec
  it.each([
    [{ ERIS_BUS_DIRECT: "1" }, false, "direct"],
    [{ ERIS_BUS_DIRECT: "1" }, true, "direct"],
    [{ ERIS_BUS_LEASE: LEASE }, false, "direct"],
    [{ ERIS_BUS_LEASE: LEASE }, true, "local"],
    [{ ERIS_BUS_LEASE: LEASE, ERIS_BUS_DIRECT: "0" }, false, "local"],
    [{}, false, "local"],
    [{ ERIS_BUS_DIRECT: "yes" }, false, "refused"],
    [{ ERIS_BUS_DIRECT: "true", ERIS_BUS_LEASE: LEASE }, true, "refused"],
  ] as const)("env %j with daemon=%p selects %s", (env, daemon, kind) => {
    expect(selectTransport(env, daemon).kind).toBe(kind);
  });
});

describe("host-bound lease ()", () => {
  // admits: a lease sent without a URL, to a cleartext remote host or when malformed; each
  // refusal is paired with a good config that opens exactly one upgrade
  it("refuses before any socket opens, and opens one upgrade for a good config", async () => {
    expect(await slug({ ERIS_BUS_LEASE: LEASE })).toBe("bus-direct-url-required");
    expect(await slug({ ERIS_BUS_LEASE: LEASE, ERIS_BUS_URL: "http://example.com" })).toBe("bus-direct-url-required");
    expect(await slug({ ERIS_BUS_LEASE: "obl_nope", ERIS_BUS_URL: hub.url })).toBe("bus-lease-invalid");
    expect(await slug({ ERIS_BUS_URL: hub.url })).toBe("bus-lease-invalid");
    expect(hub.upgrades).toHaveLength(0);
    expect(await slug({ ERIS_BUS_LEASE: LEASE, ERIS_BUS_URL: hub.url })).toBeUndefined();
    open();
    await hub.until(() => hub.leaseConnected() === 1, "the lease socket");
    expect(hub.upgrades).toHaveLength(1);
  });

  // admits: the lease escaping into the URL, a log line or an error; the bearer header is its only home
  it("sends the lease only as the bearer and never logs it", async () => {
    const link = open({ onError: () => undefined });
    await hub.until(() => hub.leaseConnected() === 1, "the lease socket");
    hub.sendRawToLeases(JSON.stringify({ t: "error", code: "scope_denied", ref: "pub-1" }));
    await eventually(() => lines.some((l) => l.includes("bus.hub_error")), "the hub_error line");
    const up = hub.upgrades[0];
    expect(up?.authorization).toBe(`Bearer ${LEASE}`);
    expect(up?.machine).toBe(directMachineId("worker-1"));
    expect(`${up?.path}?machine=${up?.machine}`).not.toContain("obl_");
    expect(lines.join("")).not.toContain("obl_");
    expect(link.state()).toBe("connected");
  });
});

describe("a direct session", () => {
  // admits: attach/subscribe sent out of order or not re-sent after a drop, which leaves a
  // reconnected sandbox deaf; a revoke closes 1008 and the client must come back attached
  it("attaches then subscribes on connect and again after a drop", async () => {
    open();
    await hub.until(() => hub.leaseFrames.length >= 2, "attach and subscribe");
    expect(hub.leaseFrames.map((f) => f.t)).toEqual(["session_attach", "subscribe"]);
    expect(hub.leaseFrames[0]).toMatchObject({ session: "worker-1", runtime: "sdk", issue: "ABC-5030" });
    expect(hub.leaseFrames[1]).toMatchObject({ patterns: ["session:worker-1", "issue:ABC-5030"] });
    hub.revokeLeases();
    await hub.until(() => hub.leaseFrames.length >= 4, "attach and subscribe again");
    expect(hub.leaseFrames.slice(2).map((f) => f.t)).toEqual(["session_attach", "subscribe"]);
  });

  // admits: a publish that reaches the hub un-screened; the secret guard runs before any frame is built
  it("publishes a clean message, and sends nothing for a credential-bearing or malformed one", async () => {
    const heard: string[] = [];
    const link = open({ onChannelEvent: (f) => heard.push(f.message.body) });
    await hub.until(() => hub.leaseConnected() === 1 && hub.leaseFrames.length >= 2, "attached");
    const sent = link.publish(NUDGE);
    expect(Result.isSuccess(sent)).toBe(true);
    await eventually(() => heard.length === 1, "the channel_event");
    expect(heard).toEqual(["hello"]);
    const before = hub.leaseFrames.length;
    const secret = link.publish({ ...NUDGE, body: `token ghp_${"x".repeat(36)}` });
    expect(Result.isFailure(secret) && secret.failure).toEqual({ reason: "secret_in_payload", prefix: "ghp_" });
    expect(Result.isFailure(link.publish({ ...NUDGE, kind: "nope" }))).toBe(true);
    expect(hub.leaseFrames).toHaveLength(before);
  });

  // admits: a publish queued while down and replayed on reconnect under a stale id
  it("refuses a publish while no socket is open and queues nothing", async () => {
    const link = open();
    const early = link.publish(NUDGE);
    expect(Result.isFailure(early) && early.failure).toEqual({ reason: "not_connected" });
    await hub.until(() => hub.leaseFrames.length >= 2, "attached");
    expect(hub.leaseFrames.some((f) => f.t === "publish")).toBe(false);
  });

  // admits: stop() leaving the session attached on the hub
  it("detaches on stop", async () => {
    const link = open();
    await hub.until(() => hub.leaseFrames.length >= 2, "attached");
    await link.stop();
    await hub.until(() => hub.leaseFrames.some((f) => f.t === "session_detach"), "the detach");
    expect(hub.leaseFrames.at(-1)).toEqual({ t: "session_detach", session: "worker-1" });
  });

  // admits: a malformed session or pattern opening a socket anyway
  it("opens nothing for a session or pattern the wire refuses", () => {
    const refuse = (patterns: readonly string[], id = "worker-1") =>
      openDirect({ config: { url: hub.url, lease: LEASE }, session: { id, runtime: "sdk" }, patterns, log: log() });
    expect(refuse([])).toBeNull();
    expect(refuse(["gh:pr:a/b#1"])).toBeNull();
    expect(refuse(["session:x"], "operator")).toBeNull();
    expect(hub.upgrades).toHaveLength(0);
  });
});

describe("hub client reads bus-wire@3 server frames", () => {
  // admits: a roster or channel_event frame logged as bus.frame_refused by a hub client that has no
  // handler for it (the roster reaches every member socket once the flag is on)
  it("delivers a roster to its handler and drops an unhandled decoded frame without a refusal line", async () => {
    const rosters: number[] = [];
    const withHandler = connectHub({
      url: hub.url,
      token: "sib_member",
      machine: "m-1",
      log: createBusLog((l) => lines.push(l)),
      onRoster: (r) => rosters.push(r.sessions.length),
    });
    await hub.until(() => hub.connected() === 1, "the member socket");
    hub.sendRaw(JSON.stringify({ t: "roster", sessions: [] }));
    hub.sendRaw(JSON.stringify({ t: "channel_event", c_seq: 1, session: "s", from: "operator", sent_at: "2026-11-18T10:00:00Z", message: NUDGE }));
    hub.sendRaw(JSON.stringify({ t: "bogus" }));
    await eventually(() => lines.some((l) => l.includes("bus.frame_refused")), "the refusal of the undecodable frame");
    expect(rosters).toEqual([0]);
    expect(lines.filter((l) => l.includes("bus.frame_refused"))).toHaveLength(1);
    await withHandler.stop();
  });
});

describe("a standalone process", () => {
  // admits: direct mode needing the daemon, a login or a bus directory; ERIS_BUS_DIRECT=1 plus a
  // lease and a URL must be enough, and must leave no bus.sock behind
  it("connects, subscribes and publishes over the lease with no daemon", async () => {
    const busDir = join(scratch, "bus");
    mkdirSync(busDir);
    const proc = Bun.spawn(["bun", join(import.meta.dir, "helpers/direct-probe.ts")], {
      env: { PATH: process.env.PATH ?? "", ERIS_BUS_DIRECT: "1", ERIS_BUS_LEASE: LEASE, ERIS_BUS_URL: hub.url, ERIS_BUS_DIR: busDir, HOME: join(scratch, "home") },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect([code, err.includes("obl_")]).toEqual([0, false]);
    expect(JSON.parse(out.trim())).toEqual({ c_seq: 1, from: "probe-1", body: "ping" });
    expect(hub.leaseFrames.map((f) => f.t)).toEqual(["session_attach", "subscribe", "publish", "session_detach"]);
    expect(hub.upgrades.map((u) => u.authorization)).toEqual([`Bearer ${LEASE}`]);
    expect(readdirSync(busDir)).toEqual([]);
    expect(existsSync(join(busDir, "bus.sock"))).toBe(false);
  });
});

describe("local-daemon verbs under ERIS_BUS_DIRECT=1", () => {
  // admits: ERIS_BUS_DIRECT=1 silently spawning a daemon (which needs a login) for a verb that cannot
  // speak the direct transport; the black-box exit and the absent socket are what a caller sees.
  // Paired with the same verb without the variable, which does start the machinery (login-required, exit 3).
  it("refuses bus-direct-mode and starts no daemon, where the same verb without it reaches the login check", async () => {
    const sb = sandbox("eris-bus-direct-cli-");
    try {
      const refused = await sb.run(["bus", "subscribe", "linear:issue:ABC-1"], { env: { ERIS_BUS_DIRECT: "1" } });
      expect([refused.status, /^slug: (\S+)$/m.exec(refused.stderr)?.[1]]).toEqual([3, "bus-direct-mode"]);
      expect(existsSync(join(sb.home, ".eris", "bus.sock"))).toBe(false);
      const plain = await sb.run(["bus", "subscribe", "linear:issue:ABC-1"], { env: { ERIS_YAKS_TOKEN: undefined, ERIS_YAKS_URL: undefined } });
      expect(/^slug: (\S+)$/m.exec(plain.stderr)?.[1]).not.toBe("bus-direct-mode");
    } finally {
      sb.cleanup();
    }
  });
});
