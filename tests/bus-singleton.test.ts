/**
 * The bus daemon's client-side singleton rules (src/adapters/bus/singleton.ts): which
 * directory, which daemon a client replaces on its own, and the start and replace paths against a
 * fake spawner and fake sockets. The end-to-end paths (a real detached daemon, a real handover)
 * are tests/bus-cli.test.ts; this file holds the decisions and refusals a real daemon cannot be
 * made to show cheaply.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import * as Effect from "effect/Effect";
import { SOCKET_PATH_MAX, busPaths, busRunState, isBusRun, isBusRunCommand, startBus } from "../plugins/bus/daemon";
import type { BusHandle, BusIdentity, BusPaths } from "../plugins/bus/daemon";
import { ensureBus, lockHolder, probeDaemon, replaceBus, resolveBusDir, resolveOrgBusPaths, startDetached, staleness } from "../plugins/bus/singleton";
import { startBusHub } from "./helpers/bus-hub";
import type { SpawnDaemon } from "../plugins/bus/singleton";

setDefaultTimeout(60_000);

let root: string;
let paths: BusPaths;
const servers: Array<{ stop(force?: boolean): void }> = [];
const holders: Subprocess[] = [];
const daemons: BusHandle[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "eris-bus-s-"));
  paths = busPaths(join(root, "b"));
  mkdirSync(paths.dir, { recursive: true });
});

afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop();
  for (const h of holders.splice(0)) h.kill("SIGKILL");
  for (const s of servers.splice(0)) s.stop(true);
  rmSync(root, { recursive: true, force: true });
});

/** A socket at `paths.socket` that answers every line with `reply` (or nothing) and closes. */
function fakeDaemon(reply: string | null): void {
  servers.push(
    Bun.listen({
      unix: paths.socket,
      socket: {
        data(socket) {
          if (reply === null) return;
          socket.write(`${reply}\n`);
          socket.end();
        },
      },
    }),
  );
}

/** `bus.lock` naming `pid`, as Hera writes it. */
function holdLock(pid: number): void {
  mkdirSync(paths.lock, { recursive: true });
  writeFileSync(join(paths.lock, "pid"), String(pid));
}

/** A live process whose command line reads `eris bus run`, as a real daemon's does. */
async function busRunHolder(): Promise<number> {
  const proc = Bun.spawn(["bash", "-c", 'exec -a "eris bus run" sleep 30'], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  holders.push(proc);
  const end = Date.now() + 2000;
  while (!isBusRun(proc.pid)) {
    if (Date.now() > end) throw new Error("the stand-in bus run never showed its command line");
    await Bun.sleep(20);
  }
  return proc.pid;
}

const SELF: BusIdentity = { version: "v1.2.0", build: "b-new", exe: "/opt/eris/bin/eris" };

describe("resolveBusDir", () => {
  // admits: an empty ERIS_BUS_DIR (an unset var exported blank) selects the cwd instead of the home default
  it.each([
    ["ERIS_BUS_DIR set", { ERIS_BUS_DIR: "/srv/bus" }, "/srv/bus"],
    ["ERIS_BUS_DIR empty", { ERIS_BUS_DIR: "" }, "/home/u/.eris"],
    ["ERIS_BUS_DIR unset", {}, "/home/u/.eris"],
    ["ERIS_BUS_DIR relative (ABC-4591)", { ERIS_BUS_DIR: "dev-bus" }, resolve("dev-bus")],
  ])("%s", (_label, env, dir) => {
    expect(resolveBusDir(env, "/home/u")).toBe(dir);
  });

  // admits: a caller with its own cwd resolves a relative ERIS_BUS_DIR or HOME against this
  // process's cwd, or leaves a relative HOME relative for a child to re-resolve
  it("resolves a relative ERIS_BUS_DIR or HOME against the caller's cwd", () => {
    expect(resolveBusDir({ ERIS_BUS_DIR: "dev-bus" }, "/home/u", "/work/repo")).toBe("/work/repo/dev-bus");
    expect(resolveBusDir({}, "rel-home", "/work/repo")).toBe("/work/repo/rel-home/.eris");
    expect(resolveBusDir({ ERIS_BUS_DIR: "/srv/bus" }, "rel-home", "/work/repo")).toBe("/srv/bus");
  });
});

describe("isBusRun", () => {
  // admits: algorithmic: a daemon started with a flag between the verb group and the verb (eris bus --output
  // text run) reads as not a daemon, so a second start takes its lock; or a lookalike is signalled
  it.each([
    ["/opt/eris/bin/eris bus run", true],
    ["/opt/eris/bin/eris bus run --detach", true],
    ["bun /src/eris/src/main.ts bus --output text run", true],
    ["eris bus --output=json run --replace", true],
    ["eris bus -v run", true],
    ["eris bus -- run", true],
    ["bun src/main.ts bus -- run", true],
    ["eris bus --output text -- run", true],
    ["eris bus -- runner", false],
    ["eris bus -- status", false],
    ["eris --output text bus run", true],
    ["eris bus subscribe linear:issue:*", false],
    ["eris bus status", false],
    ["vim bus-run.md", false],
    ["eris rebus run", false],
    ["eris bus runner", false],
  ] as const)("%s → %p", (command, bus) => {
    expect(isBusRunCommand(command)).toBe(bus);
  });

  // admits: a missing or failing ps reads a live holder as not a daemon (fail open), so its lock is
  // taken or its PID signalled; PATH is runtime
  it("reads a live PID as unknown when ps cannot run, which still holds the lock and is never signalled", async () => {
    const holder = await busRunHolder();
    holdLock(holder);
    const path = process.env.PATH;
    process.env.PATH = "/nonexistent";
    try {
      expect(busRunState(holder)).toBe("unknown");
      expect(isBusRun(holder)).toBe(false);
      expect(lockHolder(paths)).toBe(holder);
    } finally {
      process.env.PATH = path;
    }
    expect(busRunState(holder)).toBe("bus");
  });
});

describe("resolveOrgBusPaths", () => {
  const ORG = "01J0AAAAAAAAAAAAAAAAAAAAAB";
  // admits: a non-default org sharing the default org's directory (one daemon holding two orgs' events),
  // or ERIS_BUS_DIR collapsing both orgs into one directory
  it.each([
    ["default org, ERIS_BUS_DIR unset", {}, null, "/home/u/.eris"],
    ["default org, ERIS_BUS_DIR set", { ERIS_BUS_DIR: "/srv/bus" }, null, "/srv/bus"],
    ["another org, ERIS_BUS_DIR unset", {}, ORG, `/home/u/.eris/orgs/${ORG}`],
    ["another org, ERIS_BUS_DIR set", { ERIS_BUS_DIR: "/srv/bus" }, ORG, `/srv/bus/orgs/${ORG}`],
    ["another org, ERIS_BUS_DIR empty", { ERIS_BUS_DIR: "" }, ORG, `/home/u/.eris/orgs/${ORG}`],
  ])("%s", (_label, env, org, dir) => {
    const p = resolveOrgBusPaths(env, "/home/u", org);
    expect(p).toEqual(busPaths(dir));
  });

  // admits: an org directory whose socket a 40-byte HOME pushes past the unix socket path bound
  it("keeps an org's socket under SOCKET_PATH_MAX for a 40-byte HOME and a 26-character org id", () => {
    const home = `/home/${"x".repeat(34)}`;
    expect(Buffer.byteLength(home)).toBe(40);
    const socket = resolveOrgBusPaths({}, home, ORG).socket;
    expect(socket.endsWith(`/.eris/orgs/${ORG}/bus.sock`)).toBe(true);
    expect(Buffer.byteLength(socket)).toBeLessThanOrEqual(SOCKET_PATH_MAX);
  });
});

describe("staleness", () => {
  // admits: a dev eris, another install, or an older binary replaces the machine's daemon on its own
  // (or two builds take it from each other in turn); only an upgrade of the running binary may
  it.each([
    ["the same build", { version: "v1.2.0", build: "b-new", exe: "/opt/eris/bin/eris" }, SELF, "same"],
    ["an upgrade of the running binary", { version: "v1.1.0", build: "b-old", exe: "/opt/eris/bin/eris" }, SELF, "replace"],
    ["another install's daemon", { version: "v1.1.0", build: "b-old", exe: "/usr/local/bin/eris" }, SELF, "warn"],
    ["a checkout client", { version: "v1.1.0", build: "b-old", exe: "/opt/eris/bin/eris" }, { version: "dev", build: null, exe: "/src/eris/src/main.ts" }, "warn"],
    ["a checkout daemon, checkout client", { version: "dev", build: null, exe: "/src/eris/src/main.ts" }, { version: "dev", build: null, exe: "/src/eris/src/main.ts" }, "same"],
  ] as const)("%s → %s", (_label, daemon, self, verdict) => {
    expect(staleness(daemon, self)).toBe(verdict);
  });
});

describe("probeDaemon", () => {
  // admits: a daemon that predates `status` (it answers an unknown op bad_request) reads as not running, so a
  // client starts a second one, or as silent, so it is signalled without a check
  it("reads a bad_request answer as legacy, no listener as none, and no answer as silent", async () => {
    expect(await Effect.runPromise(probeDaemon(paths.socket, 300))).toEqual({ kind: "none" });
    fakeDaemon('{"op":"error","code":"bad_request"}');
    expect(await Effect.runPromise(probeDaemon(paths.socket, 300))).toEqual({ kind: "legacy" });
    servers.splice(0).forEach((s) => s.stop(true));
    rmSync(paths.socket, { force: true });
    fakeDaemon(null);
    expect(await Effect.runPromise(probeDaemon(paths.socket, 300))).toEqual({ kind: "silent" });
  });
});

describe("ensureBus", () => {
  const spawned: string[][] = [];
  const never: SpawnDaemon = (_p, _e, args) => {
    spawned.push([...args]);
    return { pid: 1, exitCode: () => null };
  };
  beforeEach(() => {
    spawned.length = 0;
  });

  // admits: a client spawns a second daemon while one is starting (it holds the lock, no socket yet),
  // or waits forever for one that never answers
  it("waits on a live bus daemon holding the lock instead of spawning, and fails bus-unresponsive at the deadline", async () => {
    const holder = await busRunHolder();
    holdLock(holder);
    const err = await Effect.runPromise(Effect.flip(ensureBus({ paths, env: {}, self: SELF, spawn: never, deadlineMs: 300 })));
    expect(String(err.slug)).toBe("bus-unresponsive");
    expect(err.what).toContain(`pid ${holder}`);
    expect(err.fix).toContain("eris bus run --replace --detach");
    expect(spawned).toEqual([]);
  });

  // admits: a daemon that dies at start (bad login, bad store) leaves the client polling to its deadline
  // with no pointer at the log that says why
  it("fails bus-start-failed naming bus.log when the daemon it spawned exits non-zero", async () => {
    const dies: SpawnDaemon = (_p, _e, args) => {
      spawned.push([...args]);
      return { pid: 1, exitCode: () => 3 };
    };
    const err = await Effect.runPromise(Effect.flip(ensureBus({ paths, env: {}, self: SELF, spawn: dies, deadlineMs: 2000 })));
    expect(String(err.slug)).toBe("bus-start-failed");
    expect(err.fix).toContain(paths.log);
    expect(spawned).toEqual([[]]);
  });

  // admits: the login refusal is replaced by a start failure, or a daemon is spawned that cannot sign in
  it("runs beforeSpawn first and spawns nothing when it fails", async () => {
    const refused = Effect.fail(new Error("login") as never);
    const out = await Effect.runPromise(Effect.result(ensureBus({ paths, env: {}, self: SELF, spawn: never, beforeSpawn: refused })));
    expect(out._tag).toBe("Failure");
    expect(spawned).toEqual([]);
  });

  // admits: `run --replace --detach` against a daemon too old to report a status takes the old
  // daemon's own answer for the new one's and reports success before any takeover
  it("does not take a legacy daemon's answer for the replacement it is waiting on", async () => {
    fakeDaemon('{"op":"error","code":"bad_request"}');
    const err = await Effect.runPromise(Effect.flip(startDetached(paths, {}, undefined, never, 300)));
    expect(String(err.slug)).toBe("bus-unresponsive");
    expect(spawned).toEqual([["--replace"]]);
  });

  // admits: a legacy daemon is replaced or signalled on a client's own initiative
  it("finds a legacy daemon, spawns nothing, and warns with the replace command", async () => {
    fakeDaemon('{"op":"error","code":"bad_request"}');
    const ensured = await Effect.runPromise(ensureBus({ paths, env: {}, self: SELF, spawn: never }));
    expect(ensured).toMatchObject({ status: null, action: "found" });
    expect(ensured.warning).toContain("eris bus run --replace --detach");
    expect(spawned).toEqual([]);
  });
});

describe("replaceBus", () => {
  // admits: a reused PID in a stale lock gets SIGTERM, or wedges the replace; the lock's pid file is runtime data
  it("reads a lock naming a live process that is not eris bus run as nothing to replace, signalling nothing", async () => {
    fakeDaemon('{"op":"error","code":"bad_request"}');
    holdLock(process.pid);
    const warned: string[] = [];
    expect(await Effect.runPromise(replaceBus({ paths, warn: (l) => warned.push(l), deadlineMs: 200 }))).toEqual({ kind: "none" });
    expect(warned).toEqual([]);
  });

  // admits: a holder a caller's check accepts but whose command line is not eris bus run gets SIGTERM
  it("refuses bus-handover-failed, signalling nothing, when a legacy holder's command line is not eris bus run", async () => {
    fakeDaemon('{"op":"error","code":"bad_request"}');
    holdLock(process.pid);
    const warned: string[] = [];
    const err = await Effect.runPromise(Effect.flip(replaceBus({ paths, warn: (l) => warned.push(l), deadlineMs: 200, isBusHolder: () => true })));
    // The check above accepted this PID; ps shows the test runner, so nothing is signalled.
    expect(String(err.slug)).toBe("bus-handover-failed");
    expect(err.what).toContain(`pid ${process.pid}`);
    expect(warned).toEqual([]);
  });

  // admits: a dead socket (a daemon starting or mid-handover, or a stale lock whose PID was reused
  // by another daemon) is read as a daemon that cannot hand over and its PID is signalled
  it("signals nothing when nothing listens, and fails bus-handover-failed if the holder keeps the lock", async () => {
    const holder = await busRunHolder();
    holdLock(holder);
    const warned: string[] = [];
    const err = await Effect.runPromise(Effect.flip(replaceBus({ paths, warn: (l) => warned.push(l), deadlineMs: 200 })));
    expect(String(err.slug)).toBe("bus-handover-failed");
    expect(err.what).toContain("still holds the lock");
    expect(warned).toEqual([]);
  });

  // admits: two replacers racing (two sessions after an upgrade) make the slower one fail
  // bus-handover-failed (and its starter bus-start-failed) although the takeover worked
  it("lets two concurrent replacers both settle when one handover releases the lock", async () => {
    const hub = startBusHub();
    try {
      const bus = await Effect.runPromise(
        startBus({ dir: paths.dir, identity: { version: "v1", build: null, exe: "x" }, login: { url: hub.url, token: "t" }, stderr: () => {}, backoff: () => 10, hostname: "h", handoverDeadlineMs: 50 }),
      );
      // The daemon runs in this test process: its live handle makes the lock a daemon's.
      const both = await Promise.all([1, 2].map(() => Effect.runPromise(Effect.result(replaceBus({ paths, warn: () => {} })))));
      expect(both.map((r) => (r._tag === "Success" ? r.success.kind : String(r.failure.slug)))).toEqual(["released", "released"]);
      await bus.handedOver;
    } finally {
      hub.stop();
    }
  });

  // admits: an automatic replace fan-out (N clients after an upgrade) replaces the daemon a peer just started
  it("leaves a holder other than onlyPid alone (a peer already replaced it)", async () => {
    const holder = await busRunHolder();
    holdLock(holder);
    expect(await Effect.runPromise(replaceBus({ paths, onlyPid: 999_999_999, warn: () => {} }))).toEqual({ kind: "peer", pid: holder });
  });
});

describe("a recycled PID in bus.lock", () => {
  const hubs: Array<{ stop(): void }> = [];
  // Inner afterEach runs before the outer one: stop each daemon before its hub, so none reconnects.
  afterEach(async () => {
    for (const d of daemons.splice(0)) await d.stop();
    for (const h of hubs.splice(0)) h.stop();
  });
  /** A crashed daemon's leftovers: its lock names a PID now running something else, its socket file is dead. */
  function crashedDaemon(): void {
    holdLock(process.pid);
    writeFileSync(paths.socket, "");
  }
  /** A daemon started in this process, as `eris bus run` would be. */
  function inProcess(): (p: BusPaths) => Promise<BusHandle> {
    const hub = startBusHub();
    hubs.push(hub);
    return async (p) => {
      const bus = await Effect.runPromise(startBus({ dir: p.dir, identity: SELF, login: { url: hub.url, token: "t" }, stderr: () => {}, backoff: () => 10, hostname: "h" }));
      daemons.push(bus);
      return bus;
    };
  }

  // admits: a live non-bus PID in the lock makes ensureBus wait for a daemon that will never answer
  // (bus-unresponsive) instead of starting one; PID reuse is runtime state
  it("ensureBus starts a daemon that reclaims the lock, in under 500 ms", async () => {
    crashedDaemon();
    expect(lockHolder(paths)).toBeNull();
    const run = inProcess();
    let booting: Promise<BusHandle> | null = null;
    const spawnInProcess: SpawnDaemon = (p) => {
      booting = run(p);
      return { pid: process.pid, exitCode: () => null };
    };
    const t0 = performance.now();
    const ensured = await Effect.runPromise(ensureBus({ paths, env: {}, self: SELF, spawn: spawnInProcess, deadlineMs: 2000 }));
    const elapsed = performance.now() - t0;
    await booting;
    expect(ensured).toMatchObject({ action: "started", status: { pid: process.pid } });
    expect(elapsed).toBeLessThan(500);
    expect(readFileSync(join(paths.lock, "pid"), "utf8").trim()).toBe(String(process.pid));
  });

  // admits: eris bus run --replace against a recycled PID fails bus-handover-failed (it waits on a holder
  // that is not a daemon) or bus-already-running (the new daemon refuses the foreign lock)
  it("replace finds nothing to replace and the new daemon takes the lock, in under 500 ms", async () => {
    crashedDaemon();
    const run = inProcess();
    const t0 = performance.now();
    const replaced = await Effect.runPromise(replaceBus({ paths, warn: () => {}, deadlineMs: 2000 }));
    const bus = await run(paths);
    const elapsed = performance.now() - t0;
    expect(replaced).toEqual({ kind: "none" });
    expect((await Effect.runPromise(probeDaemon(bus.socketPath))).kind).toBe("running");
    expect(elapsed).toBeLessThan(500);
  });
});

