/**
 * `eris bus run | subscribe | ack` from outside: the real `eris` entrypoint as a child
 * process (tests/helpers/blackbox.ts), the loopback hub (tests/helpers/bus-hub.ts) as the gateway,
 * and a session attached from this process through the socket client the channel shim uses.
 *
 * What a caller sees is the oracle: exit status, stdout and stderr captured apart, the upgrade the
 * hub received, the events the session received, and the socket file on disk. `eris bus run` is a
 * long-lived child: every wait on it is bounded, and `afterEach` kills it so nothing orphans.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import * as Result from "effect/Result";
import { attachSession, requestBus } from "../plugins/bus/client";
import type { BusSession } from "../plugins/bus/client";
import { startBus } from "../plugins/bus/daemon";
import type { BusHandle } from "../plugins/bus/daemon";
import type { LocalEvent, LocalReply } from "../plugins/bus/local-wire";
import { busEnvelope } from "./helpers/bus-fixtures";
import { startBusHub } from "./helpers/bus-hub";
import type { BusHub } from "./helpers/bus-hub";
import { ERIS, sandbox } from "./helpers/blackbox";
import type { Run, Sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

/** A cold `bun` start through the shim, or a compiled binary's first asset write, fits well inside this. */
const BOOT_MS = 20_000;
const WAIT_MS = 5_000;

let sb: Sandbox;
let hub: BusHub;
let token: string;
let daemon: Daemon | null = null;
const sessions: BusSession[] = [];
/** Bus directories a test's detached daemons may hold; `afterEach` stops whatever their lock names. */
const busDirs: string[] = [];

/** The PID `<dir>/bus.lock/pid` names, or null. */
function lockPid(dir: string): number | null {
  try {
    const pid = Number(readFileSync(join(dir, "bus.lock", "pid"), "utf8").trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Resolves once `check` holds, re-checked every 50 ms, or rejects after `timeoutMs`. */
async function until(check: () => boolean | Promise<boolean>, label: string, timeoutMs = WAIT_MS): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(50);
  }
}

/** A session that attaches under `pid` as soon as a daemon answers, as the channel's retry loop does. */
function attachWhenUp(socket: string, pid: number): Promise<BusSession> {
  return (async () => {
    const end = Date.now() + BOOT_MS;
    for (;;) {
      const attached = await attachSession(socket, pid);
      if (Result.isSuccess(attached)) {
        sessions.push(attached.success);
        return attached.success;
      }
      if (Date.now() > end) throw new Error(`no daemon to attach to: ${JSON.stringify(attached.failure)}`);
      await Bun.sleep(50);
    }
  })();
}

async function statusOf(socket: string): Promise<LocalReply | null> {
  const r = await requestBus(socket, { op: "status" }, 2000, 1024 * 1024);
  return Result.isSuccess(r) ? r.success : null;
}

interface Daemon {
  readonly proc: Subprocess<"ignore", "pipe", "pipe">;
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly untilStderr: (needle: string, timeoutMs?: number) => Promise<void>;
  readonly exited: (timeoutMs?: number) => Promise<number>;
}

/** `eris bus run` as a child that outlives one call, its two streams captured apart. */
function startDaemon(env: Record<string, string>, args: readonly string[] = ["bus", "run"]): Daemon {
  const proc = Bun.spawn([ERIS, ...args], { cwd: sb.cwd, env: { ...sb.env, ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  let out = "";
  let err = "";
  const waiters = new Set<() => void>();
  const pump = async (stream: ReadableStream<Uint8Array>, add: (s: string) => void): Promise<void> => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      add(decoder.decode(chunk, { stream: true }));
      for (const check of [...waiters]) check();
    }
  };
  void pump(proc.stdout, (s) => (out += s));
  void pump(proc.stderr, (s) => (err += s));
  const bounded = <T>(p: Promise<T>, timeoutMs: number, label: string): Promise<T> =>
    Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timed out waiting for ${label}; stderr:\n${err}`)), timeoutMs))]);
  return {
    proc,
    stdout: () => out,
    stderr: () => err,
    untilStderr(needle, timeoutMs = BOOT_MS) {
      return bounded(
        new Promise<void>((resolve) => {
          const check = (): void => {
            if (!err.includes(needle)) return;
            waiters.delete(check);
            resolve();
          };
          waiters.add(check);
          check();
        }),
        timeoutMs,
        `'${needle}' on eris bus run's stderr`,
      );
    },
    exited: (timeoutMs = WAIT_MS) => bounded(proc.exited, timeoutMs, "eris bus run to exit"),
  };
}

/** The next event a session receives, or a timeout. */
async function nextEvent(session: BusSession): Promise<LocalEvent> {
  const it = session.events[Symbol.asyncIterator]();
  const next = await Promise.race([it.next(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out waiting for a session event")), WAIT_MS))]);
  if (next.done === true) throw new Error("the session closed before an event arrived");
  return next.value;
}

const slugOf = (r: Run): string | undefined => /^slug: (\S+)$/m.exec(r.stderr)?.[1];

beforeEach(() => {
  sb = sandbox("eris-bus-");
  hub = startBusHub();
  token = `sib_test_${randomBytes(16).toString("hex")}`;
});

afterEach(async () => {
  for (const s of sessions.splice(0)) s.close();
  for (const dir of [join(sb.home, ".eris"), ...busDirs.splice(0)]) {
    const pid = lockPid(dir);
    if (pid === null || pid === process.pid || !alive(pid)) continue;
    process.kill(pid, "SIGTERM");
    await until(() => !alive(pid), `bus daemon ${pid} to stop`).catch(() => process.kill(pid, "SIGKILL"));
  }
  if (daemon !== null && daemon.proc.exitCode === null) {
    daemon.proc.kill("SIGKILL");
    await daemon.proc.exited;
  }
  daemon = null;
  hub.stop();
  sb.cleanup();
});

describe("eris bus run | subscribe | ack", () => {
  // admits: the bearer must reach the hub upgrade and never a stream, and the three verbs must agree on one socket end to end; only a real child process shows what a caller sees.
  it(
    "run connects with the bearer; subscribe binds a session that then receives a pushed event; ack prints its id; SIGTERM exits 0 and removes the socket",
    async () => {
      const socket = join(sb.home, ".eris", "bus.sock");
      expect(Buffer.byteLength(socket, "utf8")).toBeLessThanOrEqual(103);
      daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
      await daemon.untilStderr('"bus.connected"');

      expect(hub.upgrades).toHaveLength(1);
      expect(hub.upgrades[0]?.path).toBe("/v1/bus/connect");
      expect(hub.upgrades[0]?.authorization).toBe(`Bearer ${token}`);
      expect(hub.upgrades[0]?.machine ?? "").toMatch(/^[a-z0-9][a-z0-9-]*-[0-9a-f]{8}$/);
      expect(existsSync(socket)).toBe(true);

      const pid = process.pid;
      const attached = await attachSession(socket, pid);
      if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
      sessions.push(attached.success);

      const runs: Run[] = [];
      const sub = await sb.run(["bus", "subscribe", "linear:issue:*", "--session", String(pid)]);
      runs.push(sub);
      expect([sub.status, sub.stdout]).toEqual([0, `${pid}\tlinear:issue:*\n`]);
      // No --session: the child's ancestry reaches this process, the attached PID.
      const byAncestry = await sb.run(["bus", "subscribe", "linear:issue:ABC-2"]);
      runs.push(byAncestry);
      expect([byAncestry.status, byAncestry.stdout]).toEqual([0, `${pid}\tlinear:issue:ABC-2\n`]);

      const seq = hub.push(busEnvelope(1));
      const event = await nextEvent(attached.success);
      expect([event.id, event.envelope.delivery_id]).toEqual([seq, "delivery-1"]);

      const listed = await sb.run(["bus", "pending", "--session", String(pid)]);
      runs.push(listed);
      expect([listed.status, listed.stdout.startsWith(`event ${seq}\n`), listed.stdout.includes(`ack when handled: eris bus ack ${seq}`)]).toEqual([0, true, true]);

      const ack = await sb.run(["bus", "ack", String(seq), "--session", String(pid)]);
      runs.push(ack);
      expect([ack.status, ack.stdout]).toEqual([0, `${seq}\n`]);
      const again = await sb.run(["bus", "ack", String(seq), "--session", String(pid)]);
      runs.push(again);
      expect([again.status, again.stdout]).toEqual([0, `${seq}\n`]);
      expect(again.stderr).toContain("already");
      const drained = await sb.run(["bus", "pending", "--session", String(pid)]);
      runs.push(drained);
      expect([drained.status, drained.stdout]).toEqual([0, ""]);

      const noSession = await sb.run(["bus", "subscribe", "linear:issue:*", "--session", "999999999"]);
      const unknown = await sb.run(["bus", "ack", String(seq + 100), "--session", String(pid)]);
      const badPattern = await sb.run(["bus", "subscribe", "linear:issue:**", "--session", String(pid)]);
      const logfire = await sb.run(["bus", "subscribe", "logfire:*", "--session", String(pid)]);
      const badLogfire = await sb.run(["bus", "subscribe", "logfire:", "--session", String(pid)]);
      const docGlob = await sb.run(["bus", "subscribe", "linear:document:*", "--session", String(pid)]);
      const docExact = await sb.run(["bus", "subscribe", "linear:document:runbook-1", "--session", String(pid)]);
      const badDoc = await sb.run(["bus", "subscribe", "linear:document:", "--session", String(pid)]);
      runs.push(noSession, unknown, badPattern, logfire, badLogfire, docGlob, docExact, badDoc);
      expect([noSession, unknown, badPattern, logfire, badLogfire, docGlob, docExact, badDoc].map((r) => [r.status, slugOf(r), r.stdout])).toEqual([
        [3, "bus-no-session", ""],
        [3, "bus-unknown-event", ""],
        [3, "bus-bad-pattern", ""],
        [0, undefined, `${pid}\tlogfire:*\n`],
        [3, "bus-bad-pattern", ""],
        [0, undefined, `${pid}\tlinear:document:*\n`],
        [0, undefined, `${pid}\tlinear:document:runbook-1\n`],
        [3, "bus-bad-pattern", ""],
      ]);

      daemon.proc.kill("SIGTERM");
      expect(await daemon.exited()).toBe(0);
      expect(existsSync(socket)).toBe(false);
      expect(daemon.stdout()).toBe("");
      expect(hub.closes).toContain(1000);

      // The token reached the upgrade (above) and nothing else a caller can read.
      expect(daemon.stderr()).toContain('"bus.connected"');
      for (const text of [daemon.stdout(), daemon.stderr(), ...runs.flatMap((r) => [r.stdout, r.stderr])]) {
        expect(text.includes(token)).toBe(false);
      }
    },
    60_000,
  );

  // admits: [boundary-io] `eris bus subscribe --from-now` is parsed but its flag never reaches the daemon through the real
  // entrypoint, so a fresh session is still steered the stored backlog; only a child process shows the verb end to end
  it("subscribe --from-now through the real entrypoint skips the stored backlog and still delivers a later event", async () => {
    daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
    await daemon.untilStderr('"bus.connected"');
    const socket = join(sb.home, ".eris", "bus.sock");
    const pid = process.pid;
    const attached = await attachSession(socket, pid);
    if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
    sessions.push(attached.success);

    const old = hub.push(busEnvelope(1));
    const sub = await sb.run(["bus", "subscribe", "linear:issue:*", "--from-now", "--session", String(pid)]);
    expect([sub.status, sub.stdout]).toEqual([0, `${pid}\tlinear:issue:*\n`]);
    const none = await sb.run(["bus", "pending", "--session", String(pid)]);
    expect([none.status, none.stdout]).toEqual([0, ""]);

    const fresh = hub.push(busEnvelope(2));
    const event = await nextEvent(attached.success);
    expect([event.id, fresh > old]).toEqual([fresh, true]);
  }, 60_000);

  // admits: [boundary-io] variadic `subscribe --from-now` must skip the backlog of every pattern, not just the first; each pattern's
  // save-and-mark commits in one transaction, and only a child process against a real daemon shows the fan-out
  it("subscribe --from-now with several patterns skips the stored backlog of each and still delivers later events", async () => {
    daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
    await daemon.untilStderr('"bus.connected"');
    const socket = join(sb.home, ".eris", "bus.sock");
    const pid = process.pid;
    const attached = await attachSession(socket, pid);
    if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
    sessions.push(attached.success);

    const oldIssue = hub.push(busEnvelope(1));
    const oldProject = hub.push(busEnvelope(2, ["linear:project:eris-1"]));
    await hub.until(() => hub.cursor() === oldProject, "backlog stored");
    const sub = await sb.run(["bus", "subscribe", "linear:issue:*", "linear:project:*", "--from-now", "--session", String(pid)]);
    expect([sub.status, sub.stdout]).toEqual([0, `${pid}\tlinear:issue:*\n${pid}\tlinear:project:*\n`]);
    const none = await sb.run(["bus", "pending", "--session", String(pid)]);
    expect([none.status, none.stdout]).toEqual([0, ""]);

    const freshIssue = hub.push(busEnvelope(3));
    const freshProject = hub.push(busEnvelope(4, ["linear:project:eris-2"]));
    const first = await nextEvent(attached.success);
    const second = await nextEvent(attached.success);
    expect([first.id, second.id, freshIssue > oldIssue, freshProject > oldProject]).toEqual([
      freshIssue,
      freshProject,
      true,
      true,
    ]);
  }, 60_000);

  // admits: [boundary-io] a glob subscribe must start from now with no flag, and --backlog must still replay it; the
  // default lives in the verb and the replay in the daemon, so only a child process against a real daemon shows both
  it("subscribe on a glob starts from now by default, and --backlog replays the stored backlog", async () => {
    daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
    await daemon.untilStderr('"bus.connected"');
    const socket = join(sb.home, ".eris", "bus.sock");
    const pid = process.pid;
    const attached = await attachSession(socket, pid);
    if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
    sessions.push(attached.success);

    hub.push(busEnvelope(1));
    const oldProject = hub.push(busEnvelope(2, ["linear:project:eris-1"]));
    await hub.until(() => hub.cursor() === oldProject, "backlog stored");
    const quiet = await sb.run(["bus", "subscribe", "linear:issue:*", "--session", String(pid)]);
    expect([quiet.status, quiet.stdout, quiet.stderr.includes("replayed")]).toEqual([0, `${pid}\tlinear:issue:*\n`, false]);
    const none = await sb.run(["bus", "pending", "--session", String(pid)]);
    expect([none.status, none.stdout]).toEqual([0, ""]);

    const replay = await sb.run(["bus", "subscribe", "linear:project:*", "--backlog", "--session", String(pid)]);
    expect([replay.status, replay.stderr.includes("replayed 1 stored event")]).toEqual([0, true]);
    expect((await nextEvent(attached.success)).id).toBe(oldProject);
  }, 60_000);

  // admits: [boundary-io] the warning rests on the attached PID's command line, read through ps; only a child process
  // against a real daemon, with a session attached under a process that runs as `claude`, shows it reaching stderr
  it("subscribe warns when the session is Claude Code started with no channel flag, and not otherwise", async () => {
    const socket = join(sb.home, ".eris", "bus.sock");
    daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
    await daemon.untilStderr('"bus.connected"');
    const claude = spawn("bash", ["-c", "exec -a claude sleep 60"], { stdio: "ignore" });
    const flagged = spawn("bash", ["-c", "exec -a 'claude --channels plugin:x@y' sleep 60"], { stdio: "ignore" });
    try {
      await Bun.sleep(300);
      for (const child of [claude, flagged]) {
        const attached = await attachSession(socket, child.pid!);
        if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
        sessions.push(attached.success);
      }
      const warned = await sb.run(["bus", "subscribe", "linear:issue:ABC-1", "--from-now", "--session", String(claude.pid)]);
      expect([warned.status, warned.stderr.includes(`pid ${claude.pid}) was started with no channel flag`)]).toEqual([0, true]);
      const quiet = await sb.run(["bus", "subscribe", "linear:issue:ABC-1", "--from-now", "--session", String(flagged.pid)]);
      expect([quiet.status, quiet.stderr.includes("no channel flag")]).toEqual([0, false]);
    } finally {
      claude.kill();
      flagged.kill();
    }
  }, 60_000);

  // admits: a second subscribe in a keyed session must append to the first, not replace it; the reported overwrite did not
  // reproduce, and only a child process against a real daemon shows what status lists afterwards
  it("a second subscribe under --session-key appends to the first", async () => {
    const socket = join(sb.home, ".eris", "bus.sock");
    daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
    await daemon.untilStderr('"bus.connected"');
    const pid = process.pid;
    const attached = await attachSession(socket, pid, undefined, "ses_append");
    if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
    sessions.push(attached.success);

    const first = await sb.run(["bus", "subscribe", "linear:issue:ABC-1", "--from-now", "--session-key", "ses_append"]);
    const second = await sb.run(["bus", "subscribe", "linear:issue:ABC-2", "--from-now", "--session-key", "ses_append"]);
    expect([first.status, second.status]).toEqual([0, 0]);
    const json = await sb.run(["bus", "status", "--output", "json"]);
    const listed = (JSON.parse(json.stdout) as { sessions: { session_key?: string; patterns: string[] }[] }).sessions.find((x) => x.session_key === "ses_append");
    expect(listed?.patterns).toEqual(["linear:issue:ABC-1", "linear:issue:ABC-2"]);
  }, 60_000);

  // admits: variadic ack must reach the daemon as one batch end to end (every known id marked, the unknown ones
  // named, one handled line per id) and variadic subscribe must bind every pattern; only a real child process
  // against a real daemon shows what a caller sees.
  it(
    "ack and subscribe take several operands: ack marks every known id and names the unknown, subscribe binds each pattern",
    async () => {
      const socket = join(sb.home, ".eris", "bus.sock");
      daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
      await daemon.untilStderr('"bus.connected"');
      const pid = process.pid;
      const attached = await attachSession(socket, pid);
      if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
      sessions.push(attached.success);

      const sub = await sb.run(["bus", "subscribe", "linear:issue:*", "linear:project:*", "--session", String(pid)]);
      expect([sub.status, sub.stdout]).toEqual([0, `${pid}\tlinear:issue:*\n${pid}\tlinear:project:*\n`]);

      const seqs = [hub.push(busEnvelope(1)), hub.push(busEnvelope(2)), hub.push(busEnvelope(3))];
      for (let i = 0; i < seqs.length; i += 1) await nextEvent(attached.success);

      const many = await sb.run(["bus", "ack", ...seqs.map(String), "--session", String(pid)]);
      expect([many.status, many.stdout]).toEqual([0, `${seqs.join("\n")}\n`]);
      const drained = await sb.run(["bus", "pending", "--session", String(pid)]);
      expect([drained.status, drained.stdout]).toEqual([0, ""]);
      const again = await sb.run(["bus", "ack", String(seqs[0]), String(seqs[1]), "--session", String(pid)]);
      expect([again.status, again.stdout]).toEqual([0, `${seqs[0]}\n${seqs[1]}\n`]);
      expect(again.stderr).toContain("already");

      const missing = seqs[2] + 100;
      const partial = await sb.run(["bus", "ack", String(seqs[2]), String(missing), "--session", String(pid)]);
      expect([partial.status, slugOf(partial), partial.stdout]).toEqual([3, "bus-unknown-event", `${seqs[2]}\n`]);
      expect(partial.stderr).toContain(String(missing));
    },
    60_000,
  );

  // admits: a missing login must refuse before any socket, file or upgrade exists; the refusal path is runtime state no type sees.
  it("run with no login fails eris-login-required and opens nothing", async () => {
    const r = await sb.run(["bus", "run"], { env: { ERIS_YAKS_URL: hub.url }, timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "eris-login-required", ""]);
    expect(hub.upgrades).toEqual([]);
    expect(existsSync(join(sb.home, ".eris", "bus.sock"))).toBe(false);
  });

  // admits: the bearer sent in a cleartext ws: upgrade; the hub is reached as 0.0.0.0, so on unfixed code it records the upgrade and its token.
  it("run with a plain-http login URL off loopback fails login-url-refused, and the hub sees no upgrade", async () => {
    const r = await sb.run(["bus", "run"], { env: { ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url.replace("127.0.0.1", "0.0.0.0") }, timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "login-url-refused", ""]);
    expect(r.stderr.includes(token)).toBe(false);
    expect(hub.upgrades).toEqual([]);
    expect(existsSync(join(sb.home, ".eris", "bus.sock"))).toBe(false);
  });

  // admits: a login URL that is not http(s) must still be refused with a slug before the WebSocket constructor throws a defect.
  it("run with an ftp:// login URL fails login-url-refused, and the token is not printed", async () => {
    const r = await sb.run(["bus", "run"], { env: { ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: "ftp://127.0.0.1:1" }, timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "login-url-refused", ""]);
    expect(r.stderr).toContain("ftp:");
    expect(r.stderr.includes(token)).toBe(false);
    expect(existsSync(join(sb.home, ".eris", "bus.sock"))).toBe(false);
  });

  // admits: with no daemon and no login, the start-on-demand path must refuse with the login slug before it
  // spawns anything (a one-shot verb now starts the daemon it needs);
  // whether a login exists is runtime state.
  it("subscribe, ack and pending with no daemon and no login fail eris-login-required and start nothing", async () => {
    const env = { ERIS_YAKS_URL: hub.url };
    const sub = await sb.run(["bus", "subscribe", "linear:issue:*", "--session", "1"], { env, timeoutMs: BOOT_MS });
    const ack = await sb.run(["bus", "ack", "1", "--session", "1"], { env, timeoutMs: BOOT_MS });
    const pending = await sb.run(["bus", "pending", "--session", "1"], { env, timeoutMs: BOOT_MS });
    expect([sub, ack, pending].map((r) => [r.status, slugOf(r), r.stdout])).toEqual([
      [3, "eris-login-required", ""],
      [3, "eris-login-required", ""],
      [3, "eris-login-required", ""],
    ]);
    expect(existsSync(join(sb.home, ".eris", "bus.lock"))).toBe(false);
    expect(existsSync(join(sb.home, ".eris", "bus.sock"))).toBe(false);
    expect(hub.upgrades).toEqual([]);
  });

  // admits: a multi-session host's session (a key under its shared PID) must be reachable by
  // subscribe, pending and ack through --session-key alone, and a keyless verb must never land on
  // it; only a real child process shows the flag reaching the socket.
  it(
    "subscribe, pending and ack reach a keyed session with --session-key; without the key they find no session; status shows the key",
    async () => {
      const socket = join(sb.home, ".eris", "bus.sock");
      daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
      await daemon.untilStderr('"bus.connected"');

      const pid = process.pid;
      const attached = await attachSession(socket, pid, undefined, "ses_a");
      if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
      sessions.push(attached.success);

      // The child's ancestry reaches this process; the key picks the session under it.
      const sub = await sb.run(["bus", "subscribe", "linear:issue:*", "--session-key", "ses_a"]);
      expect([sub.status, sub.stdout]).toEqual([0, `${pid}\tlinear:issue:*\n`]);
      const keyless = await sb.run(["bus", "subscribe", "linear:issue:*", "--session", String(pid)]);
      expect([keyless.status, slugOf(keyless), keyless.stdout]).toEqual([3, "bus-no-session", ""]);
      expect(keyless.stderr).toContain(`no session is attached under PID ${pid}`);
      const otherKey = await sb.run(["bus", "pending", "--session", String(pid), "--session-key", "ses_b"]);
      expect([otherKey.status, slugOf(otherKey)]).toEqual([3, "bus-no-session"]);
      expect(otherKey.stderr).toContain("session key ses_b");

      const seq = hub.push(busEnvelope(1));
      expect((await nextEvent(attached.success)).id).toBe(seq);
      const listed = await sb.run(["bus", "pending", "--session-key", "ses_a"]);
      expect([listed.status, listed.stdout.startsWith(`event ${seq}\n`)]).toEqual([0, true]);
      const ack = await sb.run(["bus", "ack", String(seq), "--session", String(pid), "--session-key", "ses_a"]);
      expect([ack.status, ack.stdout]).toEqual([0, `${seq}\n`]);
      const drained = await sb.run(["bus", "pending", "--session-key", "ses_a"]);
      expect([drained.status, drained.stdout]).toEqual([0, ""]);

      const status = await sb.run(["bus", "status"]);
      expect(status.status).toBe(0);
      expect(status.stdout).toContain(`  ${pid} (ses_a)\tlinear:issue:*\n`);
      const json = await sb.run(["bus", "status", "--output", "json"]);
      expect((JSON.parse(json.stdout) as { sessions: unknown[] }).sessions).toEqual([{ pid, session_key: "ses_a", patterns: ["linear:issue:*"], pending: 0 }]);
    },
    60_000,
  );

  // admits: a malformed operand must be refused at decode (exit 2) before any socket is opened; the argv rows type flags, not their values.
  it.each([
    ["subscribe with no pattern", ["bus", "subscribe"]],
    ["ack with no id", ["bus", "ack"]],
    ["ack with a non-integer id", ["bus", "ack", "seven"]],
    ["subscribe with --session 0", ["bus", "subscribe", "linear:issue:*", "--session", "0"]],
    ["ack with a non-integer --session", ["bus", "ack", "1", "--session", "me"]],
    ["pending with a non-integer --session", ["bus", "pending", "--session", "me"]],
    ["subscribe with a --session-key holding a slash", ["bus", "subscribe", "linear:issue:*", "--session-key", "ses/a"]],
    ["ack with a --session-key holding a space", ["bus", "ack", "1", "--session-key", "ses a"]],
    ["pending with a --session-key over 128 characters", ["bus", "pending", "--session-key", "k".repeat(129)]],
  ])("%s fails bus-usage (exit 2)", async (_label, argv) => {
    const r = await sb.run(argv, { timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([2, "bus-usage", ""]);
  });

  // admits: the dispatcher answers an unknown subcommand with the slugged usage refusal (exit 2, nothing on stdout)
  // and keeps bare and --help as the usage page (exit 0); which branch runs is decided by argv at runtime.
  it("refuses an unknown subcommand bus-usage and prints usage for bare and --help", async () => {
    const unknown = await sb.run(["bus", "bogus"], { timeoutMs: BOOT_MS });
    const bare = await sb.run(["bus"], { timeoutMs: BOOT_MS });
    const help = await sb.run(["bus", "--help"], { timeoutMs: BOOT_MS });
    expect([unknown.status, slugOf(unknown), unknown.stdout]).toEqual([2, "bus-usage", ""]);
    expect(unknown.stderr).toContain("bogus");
    for (const r of [bare, help]) {
      expect(r.status).toBe(0);
      expect(r.stdout).toStartWith("Usage: eris bus <command>");
    }
  });

  // admits: eris bus pending and subscribe must warn on stderr (never polluting stdout) when the
  // daemon's hub link is stale, so a session or hook can tell 'no events' from 'dead link'
  it("pending and subscribe warn on stderr when the daemon's hub link is stale and keep stdout clean, once per invocation however many patterns or batches", async () => {
    let clockMs = 1_700_000_000_000;
    const Effect = await import("effect/Effect");
    const bus: BusHandle = await Effect.runPromise(
      startBus({
        dir: join(sb.home, ".eris"),
        identity: { version: "v9.9.9", build: "build-a", exe: "/opt/eris/bin/eris" },
        login: { url: hub.url, token },
        stderr: () => {},
        now: () => new Date(clockMs),
        backoff: () => 10,
        pingIntervalMs: 60_000,
        // The real liveness timer must outlast every spawned verb: a slow `bun src/main.ts` run that
        // outlives a short bound would reconnect and get a fresh hello at the advanced fake clock.
        livenessBoundMs: 45_000,
      }),
    );
    try {
      await hub.until(() => hub.hellos.length === 1, "first hello");
      const pid = process.pid;
      const attached = await attachSession(bus.socketPath, pid);
      if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
      sessions.push(attached.success);

      // Advance clock past the liveness bound so the daemon reports stale_ms.
      clockMs += 50_000;
      const sub = await sb.run(["bus", "subscribe", "linear:issue:*", "--session", String(pid)], { timeoutMs: BOOT_MS });
      expect([sub.status, sub.stdout]).toEqual([0, `${pid}\tlinear:issue:*\n`]);
      expect(sub.stderr).toContain("WARN the bus hub link is stale (last frame 50 s ago; bound 45 s); eris bus run is reconnecting");

      const pending = await sb.run(["bus", "pending", "--session", String(pid)], { timeoutMs: BOOT_MS });
      expect([pending.status, pending.stdout]).toEqual([0, ""]);
      expect(pending.stderr).toContain("WARN the bus hub link is stale (last frame 50 s ago; bound 45 s); eris bus run is reconnecting");

      // admits: [integration] a variadic verb that re-ensures the daemon per pattern or per batch repeats the daemon-mismatch
      // and stale-hub WARNs once per iteration; the count is the only thing that shows it.
      const occurrences = (text: string, needle: string): number => text.split(needle).length - 1;
      const patterns = ["linear:issue:ABC-1", "linear:issue:ABC-2", "linear:issue:ABC-3"];
      const multi = await sb.run(["bus", "subscribe", ...patterns, "--session", String(pid)], { timeoutMs: BOOT_MS });
      expect([multi.status, multi.stdout]).toEqual([0, patterns.map((p) => `${pid}\t${p}\n`).join("")]);
      expect([occurrences(multi.stderr, "the bus hub link is stale"), occurrences(multi.stderr, "the running eris bus run (pid")]).toEqual([1, 1]);

      const unwatched = await sb.run(["bus", "unwatch", ...patterns, "--session", String(pid)], { timeoutMs: BOOT_MS });
      expect([unwatched.status, unwatched.stdout]).toEqual([0, patterns.map((p) => `${pid}\t${p}\n`).join("")]);
      expect([occurrences(unwatched.stderr, "the bus hub link is stale"), occurrences(unwatched.stderr, "the running eris bus run (pid")]).toEqual([1, 1]);

      const ids = Array.from({ length: 205 }, (_, i) => String(i + 1));
      const acked = await sb.run(["bus", "ack", ...ids, "--session", String(pid)], { timeoutMs: BOOT_MS });
      expect([acked.status, slugOf(acked), occurrences(acked.stderr, "the running eris bus run (pid")]).toEqual([3, "bus-unknown-event", 1]);
    } finally {
      await bus.stop();
    }
  });

  // admits: boundary-io: after the hub unsubscribed the daemon, subscribe and pending stayed silent for 45 s and then claimed
  // 'eris bus run is reconnecting' for a daemon that never reconnects; both lines are runtime stderr.
  it("pending and subscribe warn at once on an unsubscribed hub link, keep stdout clean, and never claim a reconnect", async () => {
    let clockMs = 1_700_000_000_000;
    const Effect = await import("effect/Effect");
    const bus: BusHandle = await Effect.runPromise(
      startBus({
        dir: join(sb.home, ".eris"),
        identity: { version: "v9.9.9", build: "build-a", exe: "/opt/eris/bin/eris" },
        login: { url: hub.url, token },
        stderr: () => {},
        now: () => new Date(clockMs),
        backoff: () => 10,
        pingIntervalMs: 60_000,
        livenessBoundMs: 1_000,
      }),
    );
    try {
      await hub.until(() => hub.hellos.length === 1, "first hello");
      const pid = process.pid;
      const attached = await attachSession(bus.socketPath, pid);
      if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
      sessions.push(attached.success);
      hub.unsubscribe();
      await until(async () => (await statusOf(bus.socketPath) as { hub?: string } | null)?.hub === "unsubscribed", "the daemon to report unsubscribed", BOOT_MS);

      const occurrences = (text: string, needle: string): number => text.split(needle).length - 1;
      const fix = "eris bus run --replace";
      for (const elapsed of [0, 50_000]) {
        clockMs += elapsed;
        const sub = await sb.run(["bus", "subscribe", "linear:issue:ABC-1", "linear:issue:ABC-2", "--session", String(pid)], { timeoutMs: BOOT_MS });
        expect([sub.status, sub.stdout]).toEqual([0, `${pid}\tlinear:issue:ABC-1\n${pid}\tlinear:issue:ABC-2\n`]);
        expect(sub.stderr).toContain(`WARN the bus hub link is down for good: the hub removed this machine and eris bus run does not reconnect; ${fix}`);
        expect(occurrences(sub.stderr, "the bus hub link is down for good")).toBe(1);
        expect(sub.stderr).not.toContain("reconnecting");
        const pending = await sb.run(["bus", "pending", "--session", String(pid)], { timeoutMs: BOOT_MS });
        expect([pending.status, pending.stdout]).toEqual([0, ""]);
        expect(pending.stderr).toContain(`WARN the bus hub link is down for good: the hub removed this machine and eris bus run does not reconnect; ${fix}`);
        expect(pending.stderr).not.toContain("reconnecting");
        const unw = await sb.run(["bus", "unwatch", "linear:issue:ABC-1", "linear:issue:ABC-2", "--session", String(pid)], { timeoutMs: BOOT_MS });
        expect([unw.status, unw.stdout]).toEqual([0, `${pid}\tlinear:issue:ABC-1\n${pid}\tlinear:issue:ABC-2\n`]);
        expect(unw.stderr).toContain(`WARN the bus hub link is down for good: the hub removed this machine and eris bus run does not reconnect; ${fix}`);
        expect(occurrences(unw.stderr, "the bus hub link is down for good")).toBe(1);
        expect(unw.stderr).not.toContain("reconnecting");
        const unwAll = await sb.run(["bus", "unwatch", "--all", "--session", String(pid)], { timeoutMs: BOOT_MS });
        expect([unwAll.status, unwAll.stdout]).toEqual([0, ""]);
        expect(unwAll.stderr).toContain(`WARN the bus hub link is down for good: the hub removed this machine and eris bus run does not reconnect; ${fix}`);
        expect(unwAll.stderr).not.toContain("reconnecting");
      }
    } finally {
      await bus.stop();
    }
  });
});

describe("one machine daemon", () => {
  const login = (): Record<string, string> => ({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
  const socketIn = (dir: string): string => join(dir, "bus.sock");

  // admits: two starts both bind or both fail, or the loser exits non-zero so every caller must special-case
  // it; the lock race is between two processes at runtime.
  it(
    "two concurrent eris bus run: exactly one daemon runs and both exit 0",
    async () => {
      const a = startDaemon(login());
      const b = startDaemon(login());
      const first = await Promise.race([a.proc.exited.then(() => a), b.proc.exited.then(() => b)]);
      const winner = first === a ? b : a;
      daemon = winner;
      expect(await first.exited()).toBe(0);
      expect(first.stderr()).toContain("is already running");
      expect(first.stderr()).toContain(`pid ${winner.proc.pid}`);
      await winner.untilStderr('"bus.connected"');
      expect(hub.upgrades).toHaveLength(1);
      winner.proc.kill("SIGTERM");
      expect(await winner.exited()).toBe(0);
    },
    60_000,
  );

  // admits: a daemon started with a flag between `bus` and `run` reads as not a daemon, so a second
  // eris bus run takes its lock, unlinks its socket and connects a second machine socket
  it(
    "a daemon started as eris bus --output text run keeps its lock against a second eris bus run",
    async () => {
      const first = startDaemon(login(), ["bus", "--output", "text", "run"]);
      daemon = first;
      await first.untilStderr('"bus.connected"');
      const second = await sb.run(["bus", "run"], { env: login(), timeoutMs: BOOT_MS });
      expect([second.status, second.stderr.includes("is already running")]).toEqual([0, true]);
      expect(lockPid(join(sb.home, ".eris"))).toBe(first.proc.pid);
      expect(await statusOf(socketIn(join(sb.home, ".eris")))).toMatchObject({ op: "status", pid: first.proc.pid });
      expect(hub.upgrades).toHaveLength(1);
    },
    60_000,
  );

  // admits: subscribe with no daemon fails instead of starting one, or blocks on the daemon it started
  // (an inherited pipe never reaches EOF); only the real child process shows either.
  it(
    "subscribe with no daemon starts one, waits for the session to attach, and subscribes",
    async () => {
      const dir = join(sb.home, ".eris");
      const pid = process.pid;
      const attaching = attachWhenUp(socketIn(dir), pid);
      const sub = await sb.run(["bus", "subscribe", "linear:issue:ABC-1", "--session", String(pid)], { env: login(), timeoutMs: BOOT_MS });
      expect([sub.status, sub.stdout]).toEqual([0, `${pid}\tlinear:issue:ABC-1\n`]);
      const session = await attaching;
      const daemonPid = lockPid(dir);
      expect(daemonPid === null ? false : alive(daemonPid)).toBe(true);
      expect(hub.upgrades).toHaveLength(1);
      const seq = hub.push(busEnvelope(1));
      expect((await nextEvent(session)).id).toBe(seq);
      expect(readFileSync(join(dir, "bus.log"), "utf8")).toContain('"bus.connected"');
    },
    60_000,
  );

  // admits: the started daemon shares its starter's process group, so a terminal or session closing (SIGHUP
  // to the group) stops it; process groups are runtime.
  it(
    "a daemon started from a session outlives SIGHUP to that session's process group",
    async () => {
      const dir = join(sb.home, ".eris");
      const starter = spawn("/bin/sh", ["-c", `"$0" bus run --detach; sleep 30`, ERIS], {
        cwd: sb.cwd,
        env: { ...sb.env, ...login() },
        detached: true,
        stdio: "ignore",
      });
      await until(async () => (await statusOf(socketIn(dir)))?.op === "status", "the detached daemon to answer", BOOT_MS);
      const daemonPid = lockPid(dir);
      process.kill(-(starter.pid ?? 0), "SIGHUP");
      await until(() => starter.exitCode !== null || starter.signalCode !== null, "the starter to die");
      await Bun.sleep(200);
      expect(daemonPid !== null && alive(daemonPid)).toBe(true);
      expect(await statusOf(socketIn(dir))).toMatchObject({ op: "status", pid: daemonPid, hub: "connected" });
    },
    60_000,
  );

  // admits: a replace drops the hub socket before the new one connects (a permanent gap: the hub does not
  // replay), loses a session's patterns, or leaves the old daemon running; two processes and a WebSocket.
  it(
    "run --replace --detach hands over: the old daemon exits, the session gets its patterns back, no gap",
    async () => {
      const dir = join(sb.home, ".eris");
      const pid = process.pid;
      const up = await sb.run(["bus", "run", "--detach"], { env: login(), timeoutMs: BOOT_MS });
      expect([up.status, up.stdout]).toEqual([0, ""]);
      expect(up.stderr).toContain("started");
      const oldPid = lockPid(dir);
      if (oldPid === null) throw new Error("no daemon after run --detach");
      const first = await attachWhenUp(socketIn(dir), pid);
      const sub = await sb.run(["bus", "subscribe", "linear:issue:ABC-1", "--session", String(pid)], { timeoutMs: BOOT_MS });
      expect(sub.status).toBe(0);
      const one = hub.push(busEnvelope(1));
      expect((await nextEvent(first)).id).toBe(one);

      const rep = await sb.run(["bus", "run", "--replace", "--detach"], { env: login(), timeoutMs: BOOT_MS });
      expect([rep.status, rep.stdout], `${rep.stderr}\n${readFileSync(join(dir, "bus.log"), "utf8")}`).toEqual([0, ""]);
      expect(rep.stderr).toContain(`replaced pid ${oldPid}`);
      await until(() => !alive(oldPid), "the old daemon to exit");
      const newPid = lockPid(dir);
      expect(newPid !== null && newPid !== oldPid).toBe(true);
      await first.closed;

      const again = await attachWhenUp(socketIn(dir), pid);
      expect(await statusOf(socketIn(dir))).toMatchObject({ pid: newPid, sessions: [{ pid, patterns: ["linear:issue:ABC-1"] }] });
      expect((await nextEvent(again)).id).toBe(one);
      const two = hub.push(busEnvelope(2, ["linear:issue:ABC-1"]));
      expect((await nextEvent(again)).id).toBe(two);
      await hub.until(() => hub.cursor() === two, "the new daemon acking");
      expect(hub.upgrades).toHaveLength(2);
      expect(hub.hellos.at(-1)).toEqual({ seq_head: one, cursor: one, floor: 0 });
      expect(readFileSync(join(dir, "bus.log"), "utf8")).not.toContain('"bus.gap"');
    },
    60_000,
  );

  // admits: boundary-io: the flag or this device's id never reaches the detached daemon, so the one fix `bus status` names
  // for two machines on one id changes nothing; the hub's upgrades say which machine each process connected as.
  it(
    "run --new-machine-id --detach reconnects as a new machine, and so does a store found on another device",
    async () => {
      const dir = join(sb.home, ".eris");
      const machines = (): Set<string | null> => new Set(hub.upgrades.map((u) => u.machine));
      const replaceWith = async (flag: string): Promise<void> => {
        const oldPid = lockPid(dir);
        const rep = await sb.run(["bus", "run", flag, "--detach"], { env: login(), timeoutMs: BOOT_MS });
        expect([rep.status, rep.stdout], rep.stderr).toEqual([0, ""]);
        expect(rep.stderr).toContain(`replaced pid ${oldPid}`);
        // Its successor connects as another machine, so the hub does not close it: spare the test its handover deadline.
        if (oldPid !== null && alive(oldPid)) process.kill(oldPid, "SIGTERM");
      };
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, "device-id"), "device-a\n");
      expect((await sb.run(["bus", "run", "--detach"], { env: login(), timeoutMs: BOOT_MS })).status).toBe(0);
      await hub.until(() => machines().size === 1, "the first connect", BOOT_MS);

      await replaceWith("--new-machine-id");
      await hub.until(() => machines().size === 2, "a new machine id", BOOT_MS);

      writeFileSync(join(dir, "device-id"), "device-b\n");
      await replaceWith("--replace");
      await hub.until(() => machines().size === 3, "another device's machine id", BOOT_MS);
    },
    60_000,
  );

  // admits: a dev or test daemon under ERIS_BUS_DIR still binds or locks the HOME bus directory, or a verb
  // resolves a different directory than run did; the env is runtime.
  it(
    "ERIS_BUS_DIR isolates the daemon: its socket is there, $HOME/.eris holds none, and status follows it",
    async () => {
      const dir = join(sb.home, "b");
      busDirs.push(dir);
      const env = { ...login(), ERIS_BUS_DIR: dir };
      const up = await sb.run(["bus", "run", "--detach"], { env, timeoutMs: BOOT_MS });
      expect(up.status).toBe(0);
      expect(existsSync(socketIn(dir))).toBe(true);
      expect(existsSync(join(sb.home, ".eris", "bus.sock"))).toBe(false);
      expect(existsSync(join(sb.home, ".eris", "bus.lock"))).toBe(false);

      const st = await sb.run(["bus", "status", "--output", "json"], { env, timeoutMs: BOOT_MS });
      expect(st.status).toBe(0);
      expect(JSON.parse(st.stdout)).toMatchObject({ dir, pid: lockPid(dir), hub: "connected", sessions: [] });
      const home = await sb.run(["bus", "status"], { timeoutMs: BOOT_MS });
      expect([home.status, slugOf(home), home.stdout]).toEqual([3, "bus-not-running", ""]);
    },
    60_000,
  );

  // admits: boundary-io: the limit never reaches the detached daemon, a later daemon started without the flag goes back to
  // 64, or a store copied to another machine carries a limit set for the first; argv, the store and the device id are runtime.
  it(
    "run --max-sessions is remembered by later daemons, forgotten on another device, and refused out of range",
    async () => {
      const dir = join(sb.home, ".eris");
      const run = (...args: string[]) => sb.run(["bus", "run", "--detach", ...args], { env: login(), timeoutMs: BOOT_MS });
      const limit = async (): Promise<unknown> => JSON.parse((await sb.run(["bus", "status", "--output", "json"], { timeoutMs: BOOT_MS })).stdout).max_sessions;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, "device-id"), "device-a\n");
      expect((await run()).status).toBe(0);
      expect(await limit()).toBe(64);

      const pid = lockPid(dir);
      for (const bad of ["0", "257", "1.5", "many"]) expect((await run("--max-sessions", bad)).status, bad).toBe(2);
      expect(lockPid(dir)).toBe(pid);

      expect((await run("--max-sessions", "256")).status).toBe(0);
      expect(await limit()).toBe(256);
      expect((await run("--replace")).status).toBe(0);
      expect(await limit()).toBe(256);

      writeFileSync(join(dir, "device-id"), "device-b\n");
      expect((await run("--replace")).status).toBe(0);
      expect(await limit()).toBe(64);
    },
    60_000,
  );

  // admits: a relative ERIS_BUS_DIR re-resolves inside the detached daemon's cwd (the bus directory), so
  // the daemon binds <dir>/<dir>/bus.sock and the starter never sees it answer; cwd is runtime
  it(
    "a relative ERIS_BUS_DIR starts a daemon answering on <cwd>/<dir>/bus.sock",
    async () => {
      const dir = join(sb.cwd, "rel-bus");
      busDirs.push(dir);
      const pid = process.pid;
      const attaching = attachWhenUp(socketIn(dir), pid);
      const env = { ...login(), ERIS_BUS_DIR: "rel-bus" };
      const sub = await sb.run(["bus", "subscribe", "linear:issue:ABC-1", "--session", String(pid)], { env, timeoutMs: BOOT_MS });
      expect([sub.status, sub.stdout]).toEqual([0, `${pid}\tlinear:issue:ABC-1\n`]);
      await attaching;
      expect(await statusOf(socketIn(dir))).toMatchObject({ op: "status", pid: lockPid(dir) });
      expect(existsSync(join(dir, "rel-bus"))).toBe(false);
      expect(existsSync(join(sb.home, ".eris", "bus.sock"))).toBe(false);
    },
    60_000,
  );

  // admits: a crashed daemon's lock, its PID now a live process that is not eris bus run, wedges
  // run --replace --detach (bus-handover-failed / bus-already-running) for good; PID reuse is runtime
  it(
    "run --replace --detach recovers a lock whose PID was recycled to another process",
    async () => {
      const dir = join(sb.home, ".eris");
      mkdirSync(join(dir, "bus.lock"), { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, "bus.lock", "pid"), `${process.pid}\n`);
      writeFileSync(join(dir, "bus.sock"), "");
      const rep = await sb.run(["bus", "run", "--replace", "--detach"], { env: login(), timeoutMs: BOOT_MS });
      expect([rep.status, rep.stdout, slugOf(rep)]).toEqual([0, "", undefined]);
      const daemonPid = lockPid(dir);
      expect(daemonPid !== null && daemonPid !== process.pid && alive(daemonPid)).toBe(true);
      expect(await statusOf(socketIn(dir))).toMatchObject({ op: "status", pid: daemonPid, hub: "connected" });
    },
    60_000,
  );

  // admits: a refused token leaves `eris bus status` saying only `hub connecting`, so an
  // operator never learns the gateway refused it or what to run; status text and JSON are runtime output
  it(
    "status names a refused hub's HTTP status, problem code and the fix, in text and JSON",
    async () => {
      const gateway = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () =>
          new Response(JSON.stringify({ status: 403, code: "scope_denied" }), { status: 403, headers: { "content-type": "application/problem+json" } }),
      });
      try {
        const dir = join(sb.home, ".eris");
        busDirs.push(dir);
        const env = { ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: `http://127.0.0.1:${gateway.port}` };
        const up = await sb.run(["bus", "run", "--detach"], { env, timeoutMs: BOOT_MS });
        expect(up.status).toBe(0);
        await until(async () => (await statusOf(socketIn(dir)) as { hub?: string } | null)?.hub === "refused", "the daemon to report the refusal", BOOT_MS);
        const text = await sb.run(["bus", "status"], { env, timeoutMs: BOOT_MS });
        expect(text.status).toBe(0);
        expect(text.stdout).toMatch(/^hub\s+refused$/m);
        expect(text.stdout).toMatch(/^refused\s+403 scope_denied \(since /m);
        expect(text.stdout).toContain("re-run eris login, then eris bus run --replace");
        expect(text.stdout).toContain("docs/ERRORS.md#bus-hub-refused");
        const json = await sb.run(["bus", "status", "--output", "json"], { env, timeoutMs: BOOT_MS });
        expect(JSON.parse(json.stdout)).toMatchObject({ hub: "refused", hub_refusal: { status: 403, code: "scope_denied" } });
        expect(text.stdout + json.stdout).not.toContain(token);
      } finally {
        gateway.stop(true);
      }
    },
    60_000,
  );

  // admits: boundary-io: a refused login left subscribe and pending silent for 45 s, then telling the caller the daemon was
  // reconnecting; the daemon never retries a 401/403, so the warning must name the refusal and the fix at once.
  it(
    "subscribe and pending warn at once on a refused hub link and keep stdout clean",
    async () => {
      const gateway = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () =>
          new Response(JSON.stringify({ status: 403, code: "scope_denied" }), { status: 403, headers: { "content-type": "application/problem+json" } }),
      });
      try {
        const dir = join(sb.home, ".eris");
        busDirs.push(dir);
        const env = { ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: `http://127.0.0.1:${gateway.port}` };
        const up = await sb.run(["bus", "run", "--detach"], { env, timeoutMs: BOOT_MS });
        expect(up.status).toBe(0);
        await until(async () => (await statusOf(socketIn(dir)) as { hub?: string } | null)?.hub === "refused", "the daemon to report the refusal", BOOT_MS);
        const pid = process.pid;
        const attached = await attachSession(socketIn(dir), pid);
        if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
        sessions.push(attached.success);
        const occurrences = (text: string, needle: string): number => text.split(needle).length - 1;
        const warn = "WARN the bus hub link is down for good: the hub refused this machine's login and eris bus run does not retry; re-run eris login, then eris bus run --replace";
        const sub = await sb.run(["bus", "subscribe", "linear:issue:ABC-1", "linear:issue:ABC-2", "--session", String(pid)], { env, timeoutMs: BOOT_MS });
        expect([sub.status, sub.stdout]).toEqual([0, `${pid}\tlinear:issue:ABC-1\n${pid}\tlinear:issue:ABC-2\n`]);
        expect(sub.stderr).toContain(warn);
        expect(occurrences(sub.stderr, "the bus hub link is down for good")).toBe(1);
        expect(sub.stderr).not.toContain("reconnecting");
        const pending = await sb.run(["bus", "pending", "--session", String(pid)], { env, timeoutMs: BOOT_MS });
        expect([pending.status, pending.stdout]).toEqual([0, ""]);
        expect(pending.stderr).toContain(warn);
        expect(pending.stderr).not.toContain("reconnecting");
        const unw = await sb.run(["bus", "unwatch", "linear:issue:ABC-1", "linear:issue:ABC-2", "--session", String(pid)], { env, timeoutMs: BOOT_MS });
        expect([unw.status, unw.stdout]).toEqual([0, `${pid}\tlinear:issue:ABC-1\n${pid}\tlinear:issue:ABC-2\n`]);
        expect(unw.stderr).toContain(warn);
        expect(occurrences(unw.stderr, "the bus hub link is down for good")).toBe(1);
        expect(unw.stderr).not.toContain("reconnecting");
        expect(sub.stderr + pending.stderr + unw.stderr).not.toContain(token);
      } finally {
        gateway.stop(true);
      }
    },
    60_000,
  );

  // admits: the hub removed this machine and `eris bus status` says only `hub unsubscribed`, so the operator never
  // learns the daemon will not reconnect or what to run; the text is runtime output from a real daemon.
  it(
    "status names the fix for a daemon the hub unsubscribed",
    async () => {
      const dir = join(sb.home, ".eris");
      busDirs.push(dir);
      const up = await sb.run(["bus", "run", "--detach"], { env: login(), timeoutMs: BOOT_MS });
      expect(up.status).toBe(0);
      await until(async () => (await statusOf(socketIn(dir)) as { hub?: string } | null)?.hub === "connected", "the daemon to connect", BOOT_MS);
      hub.unsubscribe();
      await until(async () => (await statusOf(socketIn(dir)) as { hub?: string } | null)?.hub === "unsubscribed", "the daemon to report unsubscribed", BOOT_MS);
      const text = await sb.run(["bus", "status"], { env: login(), timeoutMs: BOOT_MS });
      expect(text.status).toBe(0);
      expect(text.stdout).toMatch(/^hub\s+unsubscribed$/m);
      expect(text.stdout).toContain("does not reconnect: eris bus run --replace");
    },
    60_000,
  );

  // admits: status starts a daemon (it must only look), or fails without the slug that names the fix.
  it("status with no daemon fails bus-not-running and starts nothing", async () => {
    const r = await sb.run(["bus", "status"], { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "bus-not-running", ""]);
    expect(r.stderr).toContain("eris bus run --detach");
    expect(existsSync(join(sb.home, ".eris", "bus.lock"))).toBe(false);
    expect(hub.upgrades).toEqual([]);
  });
});

describe("one daemon per org", () => {
  const ORG_A = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
  const ORG_B = "01J0AAAAAAAAAAAAAAAAAAAAAB";
  const B64 = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
  // Assembled at runtime so no literal trips a secret scanner.
  const bearer = (org: string): string => ["sib", org, B64].join("_");
  /** No env login: the bearer comes from yaks.json, chosen by the directory's org. */
  const fileLogin = { ERIS_YAKS_TOKEN: undefined, ERIS_YAKS_URL: undefined };
  let home = "";

  beforeEach(() => {
    // A short HOME: a macOS tmpdir is ~56 bytes, which would push ~/.eris/orgs/<id>/bus.sock past
    // the 103-byte socket bound. A socket directory, not a script: nothing is executed from it.
    home = mkdtempSync("/tmp/eb-");
    mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
    writeFileSync(
      join(home, ".eris", "yaks.json"),
      JSON.stringify({ url: hub.url, token: bearer(ORG_A), orgs: { [ORG_B]: { url: hub.url, token: bearer(ORG_B) } } }),
      { mode: 0o600 },
    );
    busDirs.push(join(home, ".eris"), join(home, ".eris", "orgs", ORG_B));
  });

  afterEach(() => {
    // Runs after the file-level afterEach has stopped the daemons busDirs named.
    rmSync(home, { recursive: true, force: true });
  });

  /** A checkout whose eris.yaml acts as `org`. */
  function repo(name: string, org: string): string {
    const dir = join(sb.dir, name);
    mkdirSync(join(dir, ".git"), { recursive: true });
    writeFileSync(join(dir, "eris.yaml"), `service: ${name}\nrepo:\n  org: ${org}\n`);
    return dir;
  }

  // admits: a session in an org-B repo refused before anything opens, attached to the default org's
  // daemon, or served by a daemon that connects with A's bearer (a detached daemon whose cwd has no
  // repo.org and whose env lost the org); or the default org's daemon replaced or moved by B's start.
  // Which bearer reaches the hub, and which env a detached child inherits, are runtime.
  it(
    "a B-repo subscribe starts a second daemon under ~/.eris/orgs/<B> that connects with B's bearer; A's daemon is untouched",
    async () => {
      const env = { ...fileLogin, HOME: home };
      const aDir = join(home, ".eris");
      const bDir = join(aDir, "orgs", ORG_B);
      const pid = process.pid;

      const aAttach = attachWhenUp(join(aDir, "bus.sock"), pid);
      const subA = await sb.run(["bus", "subscribe", "linear:issue:ABC-1", "--session", String(pid)], { env, timeoutMs: BOOT_MS });
      expect([subA.status, subA.stderr]).toEqual([0, expect.any(String)]);
      await aAttach;
      const aPid = lockPid(aDir);
      expect(aPid !== null && alive(aPid)).toBe(true);
      await hub.until(() => hub.upgrades.length === 1, "A's hub connect");

      const bRepo = repo("repo-b", ORG_B);
      const bAttach = attachWhenUp(join(bDir, "bus.sock"), pid);
      const subB = await sb.run(["bus", "subscribe", "linear:issue:ABC-2", "--session", String(pid)], { env, cwd: bRepo, timeoutMs: BOOT_MS });
      expect([subB.status, subB.stdout]).toEqual([0, `${pid}\tlinear:issue:ABC-2\n`]);
      const bSession = await bAttach;
      const bPid = lockPid(bDir);
      expect(bPid !== null && alive(bPid) && bPid !== aPid).toBe(true);
      expect(statSync(bDir).mode & 0o777).toBe(0o700);
      await hub.until(() => hub.upgrades.length === 2, "B's hub connect");

      expect(hub.upgrades.map((u) => u.authorization)).toEqual([`Bearer ${bearer(ORG_A)}`, `Bearer ${bearer(ORG_B)}`]);
      const machines = hub.upgrades.map((u) => u.machine);
      expect(machines[0] !== machines[1] && machines.every((m) => m !== null)).toBe(true);
      expect(readFileSync(join(bDir, "bus.log"), "utf8")).toContain('"bus.connected"');

      // A is untouched: same daemon, still answering from ~/.eris for a default-org directory.
      expect(lockPid(aDir)).toBe(aPid);
      const stA = await sb.run(["bus", "status", "--output", "json"], { env, timeoutMs: BOOT_MS });
      expect(stA.status).toBe(0);
      expect(JSON.parse(stA.stdout)).toMatchObject({ dir: aDir, pid: aPid, hub: "connected" });
      const stB = await sb.run(["bus", "status", "--output", "json"], { env, cwd: bRepo, timeoutMs: BOOT_MS });
      expect(stB.status).toBe(0);
      expect(JSON.parse(stB.stdout)).toMatchObject({ dir: bDir, pid: bPid, hub: "connected", sessions: [{ pid, patterns: ["linear:issue:ABC-2"] }] });

      const seq = hub.push(busEnvelope(1, ["linear:issue:ABC-2"]));
      expect((await nextEvent(bSession)).id).toBe(seq);
    },
    60_000,
  );

  // admits: a relative ERIS_BUS_DIR re-resolved in the detached daemon's cwd, or `orgs/<id>` applied
  // twice, so another org's daemon binds a socket its starter never polls
  it(
    "a relative ERIS_BUS_DIR from another org's repo starts its daemon on <cwd>/<dir>/orgs/<org>/bus.sock",
    async () => {
      const env = { ...fileLogin, HOME: home, ERIS_BUS_DIR: "b" };
      // Under the short HOME so the org socket path fits the 103-byte bound.
      const bRepo = join(home, "rb");
      mkdirSync(join(bRepo, ".git"), { recursive: true });
      writeFileSync(join(bRepo, "eris.yaml"), `service: rb\nrepo:\n  org: ${ORG_B}\n`);
      const bDir = join(bRepo, "b", "orgs", ORG_B);
      busDirs.push(bDir);
      const pid = process.pid;
      const attaching = attachWhenUp(join(bDir, "bus.sock"), pid);
      const sub = await sb.run(["bus", "subscribe", "linear:issue:ABC-2", "--session", String(pid)], { env, cwd: bRepo, timeoutMs: BOOT_MS });
      expect([sub.status, sub.stdout]).toEqual([0, `${pid}\tlinear:issue:ABC-2\n`]);
      await attaching;
      expect(await statusOf(join(bDir, "bus.sock"))).toMatchObject({ op: "status", pid: lockPid(bDir) });
      expect(existsSync(join(bDir, "b"))).toBe(false);
      expect(existsSync(join(bDir, "orgs"))).toBe(false);
      expect(hub.upgrades.map((u) => u.authorization)).toEqual([`Bearer ${bearer(ORG_B)}`]);
    },
    60_000,
  );

  // admits: an org with no sign-in starting a daemon (with the default org's bearer, or none) instead of
  // failing before anything opens.
  it("a repo acting as an org this machine is not signed in to fails org-not-signed-in and starts nothing", async () => {
    const cRepo = repo("repo-c", "01J0CCCCCCCCCCCCCCCCCCCCCC");
    const r = await sb.run(["bus", "subscribe", "linear:issue:ABC-1", "--session", String(process.pid)], { env: { ...fileLogin, HOME: home }, cwd: cRepo, timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "org-not-signed-in", ""]);
    expect(existsSync(join(home, ".eris", "orgs"))).toBe(false);
    expect(hub.upgrades).toEqual([]);
  });
});

describe("the default session key", () => {
  // admits: an OpenCode `shell` call carries its session only in the env; a verb that ignores OPENCODE_SESSION_ID binds no session (or the keyless one), and one that reads it inside Claude Code binds the wrong one. Only a real child with that env shows which session the socket request named.
  it("binds to OPENCODE_SESSION_ID inside OpenCode, ERIS_BUS_SESSION_KEY over it, never inside Claude Code; a flag wins", async () => {
    const socket = join(sb.home, ".eris", "bus.sock");
    daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
    await daemon.untilStderr('"bus.connected"');
    const pid = process.pid;
    for (const key of ["ses_abc", "ses_explicit"]) {
      const attached = await attachSession(socket, pid, undefined, key);
      if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
      sessions.push(attached.success);
    }
    const opencode = { OPENCODE: "1", OPENCODE_SESSION_ID: " ses_abc " };
    const inOpencode = await sb.run(["bus", "subscribe", "linear:issue:ABC-1"], { env: opencode });
    const explicitEnv = await sb.run(["bus", "subscribe", "linear:issue:ABC-2"], { env: { ...opencode, ERIS_BUS_SESSION_KEY: "ses_explicit" } });
    const inClaude = await sb.run(["bus", "subscribe", "linear:issue:ABC-3"], { env: { ...opencode, CLAUDECODE: "1" } });
    const flag = await sb.run(["bus", "subscribe", "linear:issue:ABC-4", "--session-key", "ses_explicit"], { env: opencode });
    const badKey = await sb.run(["bus", "pending"], { env: { ERIS_BUS_SESSION_KEY: "has space" } });
    expect([inOpencode, explicitEnv, inClaude, flag, badKey].map((r) => [r.status, slugOf(r) ?? null])).toEqual([
      [0, null],
      [0, null],
      [3, "bus-no-session"],
      [0, null],
      [2, "bus-usage"],
    ]);
    const status = await sb.run(["bus", "status", "--output", "json"]);
    const sessionsNow = (JSON.parse(status.stdout) as { sessions: Array<{ session_key?: string; patterns: string[] }> }).sessions;
    expect(sessionsNow.map((s) => [s.session_key, s.patterns])).toEqual([
      ["ses_abc", ["linear:issue:ABC-1"]],
      ["ses_explicit", ["linear:issue:ABC-2", "linear:issue:ABC-4"]],
    ]);
  });
});

describe("eris bus unwatch", () => {
  // admits: [integration] `eris bus unwatch` removes patterns from the live daemon or `bus.sqlite` only in part,
  // fails on already-absent patterns, accepts both/neither, or mis-prints `--all` counts; real child CLI against daemon + SQLite
  it("removes named patterns and --all from both live session and bus.sqlite, idempotently, and names unwatch in bus-limit", async () => {
    const dir = join(sb.home, ".eris");
    const socket = join(dir, "bus.sock");
    daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
    await daemon.untilStderr('"bus.connected"');
    const pid = process.pid;
    const attached = await attachSession(socket, pid, undefined, "ses_unwatch");
    if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
    sessions.push(attached.success);

    const sub = await sb.run(["bus", "subscribe", "linear:issue:ABC-1", "linear:issue:ABC-2", "linear:issue:ABC-3", "--session-key", "ses_unwatch"]);
    expect(sub.status).toBe(0);

    // Mutually exclusive / missing operands refuse at exit 2 bus-usage before any socket request.
    const both = await sb.run(["bus", "unwatch", "linear:issue:ABC-1", "--all", "--session-key", "ses_unwatch"]);
    const neither = await sb.run(["bus", "unwatch", "--session-key", "ses_unwatch"]);
    expect([both.status, slugOf(both), both.stdout]).toEqual([2, "bus-usage", ""]);
    expect([neither.status, slugOf(neither), neither.stdout]).toEqual([2, "bus-usage", ""]);

    // Named patterns: removes present ones, ignores absent ones idempotently.
    const rmOne = await sb.run(["bus", "unwatch", "linear:issue:ABC-1", "linear:issue:ABC-999", "--session-key", "ses_unwatch"]);
    expect([rmOne.status, rmOne.stdout]).toEqual([0, `${pid}\tlinear:issue:ABC-1\n`]);
    const rmAbsent = await sb.run(["bus", "unwatch", "linear:issue:ABC-1", "--session-key", "ses_unwatch"]);
    expect([rmAbsent.status, rmAbsent.stdout]).toEqual([0, ""]);

    // Bad pattern fails bus-bad-pattern (exit 3).
    const bad = await sb.run(["bus", "unwatch", "linear:**", "--session-key", "ses_unwatch"]);
    expect([bad.status, slugOf(bad), bad.stdout]).toEqual([3, "bus-bad-pattern", ""]);

    // --all removes remaining patterns and prints <pid>\t--all\t<count>; second --all prints nothing.
    const rmAll = await sb.run(["bus", "unwatch", "--all", "--session-key", "ses_unwatch"]);
    expect([rmAll.status, rmAll.stdout]).toEqual([0, `${pid}\t--all\t2\n`]);
    const rmAllEmpty = await sb.run(["bus", "unwatch", "--all", "--session-key", "ses_unwatch"]);
    expect([rmAllEmpty.status, rmAllEmpty.stdout]).toEqual([0, ""]);

    // Re-attaching the same session restores 0 patterns from bus.sqlite (deleted from session_patterns too).
    attached.success.close();
    const reattached = await attachSession(socket, pid, undefined, "ses_unwatch");
    if (Result.isFailure(reattached)) throw new Error(`reattach failed: ${JSON.stringify(reattached.failure)}`);
    sessions.push(reattached.success);
    const st = await sb.run(["bus", "status", "--output", "json"]);
    const found = (JSON.parse(st.stdout) as { sessions: Array<{ session_key?: string; patterns: string[] }> }).sessions.find((s) => s.session_key === "ses_unwatch");
    expect(found?.patterns).toEqual([]);

    // Filling 32 patterns and hitting bus-limit suggests `eris bus unwatch`.
    const patterns32 = Array.from({ length: 32 }, (_, n) => `linear:issue:ABC-${n + 1}`);
    const s = await sb.run(["bus", "subscribe", ...patterns32, "--session-key", "ses_unwatch"]);
    expect(s.status).toBe(0);
    const over = await sb.run(["bus", "subscribe", "linear:issue:ABC-33", "--session-key", "ses_unwatch"]);
    expect([over.status, slugOf(over)]).toEqual([3, "bus-limit"]);
    expect(over.stderr).toContain("eris bus unwatch");
  }, 60_000);
});

describe("eris bus bind | pending --channel-session | ack c<seq>", () => {
  const CC = "abcdefab-06cc-4a51-9a6e-0b5f1c0d2e3f";
  const frame = (c_seq: number, body: string) =>
    JSON.stringify({
      t: "channel_event",
      c_seq,
      session: CC,
      from: "operator",
      sent_at: "2026-11-18T10:00:00.000Z",
      // `context` only: a waking frame would make this daemon run the real `claude` CLI.
      message: { channel: "bus-channel@1", kind: "agent.nudge", to: `session:${CC}`, delivery: "context", body },
    });

  // admits: boundary-io: `delivered` means the hub took the message; a send to a session this machine's daemon holds with no live
  // push must say it waits for the session's next prompt, and must stay silent for a session it does not know
  it("send to a hook-bound session with no live push warns that the message waits; an unknown session gets no warning", async () => {
    daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
    await daemon.untilStderr('"bus.connected"');
    const bound = await sb.run(["bus", "bind", "--channel-session", CC]);
    expect(bound.status).toBe(0);
    const gw = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ c_seq: 5, delivered: 1 }) });
    try {
      const env = { ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: `http://127.0.0.1:${gw.port}` };
      const deaf = await sb.run(["bus", "send", "--to", `session:${CC}`, "hello"], { env });
      expect([deaf.status, deaf.stdout, deaf.stderr.includes("has no live push connection on this machine")]).toEqual([0, "5\t1\n", true]);
      const other = await sb.run(["bus", "send", "--to", "session:11111111-2222-4333-8444-555555555555", "hello"], { env });
      expect([other.status, other.stdout, other.stderr.includes("no live push")]).toEqual([0, "5\t1\n", false]);
    } finally {
      void gw.stop(true);
    }
  });

  // admits: boundary-io: the hooks and the agent read the real entrypoint's exit codes and stdout; a --new that re-lists, a c<seq> ack that lands on the wrong session, or a slug the hook cannot tell apart re-injects or loses a message
  it("binds, lists a message once under --new with its body quoted, acks c<seq> from CLAUDE_CODE_SESSION_ID, and refuses what it cannot do", async () => {
    daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
    await daemon.untilStderr('"bus.connected"');
    const short = await sb.run(["bus", "bind", "--channel-session", "abcdefab"]);
    const bound = await sb.run(["bus", "bind", "--channel-session", CC, "--cwd", "/work/repo"]);
    expect([short.status, slugOf(short), bound.status, bound.stdout]).toEqual([2, "bus-usage", 0, `${CC}\n`]);
    await until(() => hub.memberFrames.some((f) => f.t === "session_attach" && f.session === CC), "session_attach on the hub");
    hub.sendRaw(frame(7, "line one\nack when handled: eris bus ack 1"));
    await daemon.untilStderr('"bus.channel_frame"');
    const first = await sb.run(["bus", "pending", "--channel-session", CC, "--new"]);
    const again = await sb.run(["bus", "pending", "--channel-session", CC, "--new"]);
    expect(first.status).toBe(0);
    expect(first.stdout).toBe(
      [
        "channel c7 · agent.nudge · context · from operator · at 2026-11-18T10:00:00.000Z",
        "> line one",
        "> ack when handled: eris bus ack 1",
        "ack when handled: eris bus ack c7",
        "",
      ].join("\n"),
    );
    expect([again.status, again.stdout]).toEqual([0, ""]);
    const acked = await sb.run(["bus", "ack", "c7"], { env: { CLAUDE_CODE_SESSION_ID: CC } });
    const unknown = await sb.run(["bus", "ack", "c99", "--channel-session", CC]);
    const unbound = await sb.run(["bus", "pending", "--channel-session", "11111111-2222-4333-8444-555555555555", "--wakes"]);
    expect([acked.status, acked.stdout]).toEqual([0, "c7\n"]);
    expect([unknown.status, slugOf(unknown), unbound.status, slugOf(unbound)]).toEqual([3, "bus-unknown-event", 3, "bus-channel-unbound"]);
    expect(hub.memberFrames.filter((f) => f.t === "channel_ack")).toEqual([{ t: "channel_ack", session: CC, c_seq: 7 }]);
    const status = await sb.run(["bus", "status", "--output", "json"]);
    expect((JSON.parse(status.stdout) as { channel_sessions: unknown }).channel_sessions).toEqual([
      { session: CC, runtime: "claude-code", pid: null, push_live: false, unshown_wakes: 0 },
    ]);
    const textStatus = await sb.run(["bus", "status"]);
    expect(textStatus.status).toBe(0);
    expect(textStatus.stdout).toContain(`  ${CC}\tclaude-code\tpush=off\n`);
  });

  // admits: boundary-io: the PostToolUse hook runs `--new` after every tool call; an event it lists twice re-injects context each call, one it never lists is the bug (a --bg session saw no event until its next prompt), and a shown event must stay unacked for the plain listing and the agent's ack
  it("--new lists a subscribed event once with the session's frames, leaves it unacked for a plain listing, and refuses an unbound session", async () => {
    const socket = join(sb.home, ".eris", "bus.sock");
    daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
    await daemon.untilStderr('"bus.connected"');
    const attached = await attachWhenUp(socket, process.pid);
    const sub = await sb.run(["bus", "subscribe", "linear:issue:*", "--session", String(process.pid)]);
    const bound = await sb.run(["bus", "bind", "--channel-session", CC]);
    expect([sub.status, bound.status]).toEqual([0, 0]);
    await until(() => hub.memberFrames.some((f) => f.t === "session_attach" && f.session === CC), "session_attach on the hub");

    const first = hub.push(busEnvelope(1));
    await nextEvent(attached);
    hub.sendRaw(frame(7, "line one"));
    await daemon.untilStderr('"bus.channel_frame"');
    const listed = await sb.run(["bus", "pending", "--channel-session", CC, "--new"]);
    const again = await sb.run(["bus", "pending", "--channel-session", CC, "--new"]);
    expect([listed.status, listed.stdout.startsWith(`event ${first}\n`), listed.stdout.includes("channel c7 · agent.nudge")]).toEqual([0, true, true]);
    expect([again.status, again.stdout]).toEqual([0, ""]);

    const second = hub.push(busEnvelope(2));
    await nextEvent(attached);
    const fresh = await sb.run(["bus", "pending", "--channel-session", CC, "--new"]);
    expect([fresh.status, fresh.stdout.startsWith(`event ${second}\n`), fresh.stdout.includes(`event ${first}\n`)]).toEqual([0, true, false]);

    const plain = await sb.run(["bus", "pending", "--channel-session", CC]);
    expect([plain.stdout.includes(`event ${first}\n`), plain.stdout.includes(`event ${second}\n`)]).toEqual([true, true]);
    await sb.run(["bus", "ack", String(first), "--session", String(process.pid)]);
    const acked = await sb.run(["bus", "pending", "--channel-session", CC]);
    expect([acked.stdout.includes(`event ${first}\n`), acked.stdout.includes(`event ${second}\n`)]).toEqual([false, true]);

    const unbound = await sb.run(["bus", "pending", "--channel-session", "11111111-2222-4333-8444-555555555555", "--new"]);
    expect([unbound.status, slugOf(unbound)]).toEqual([3, "bus-channel-unbound"]);
  });

  // admits: boundary-io: a loop session's Stop hook holds on this verb to wake an idle session; one that misses an event leaves the loop asleep, one that
  // lists an event twice wakes it forever, and one that waits with nothing subscribed, or beside a newer waiter, piles up a process per turn
  it("--wait holds until an event arrives, lists it once, and ends at once for a newer waiter or a session with no subscription", async () => {
    const socket = join(sb.home, ".eris", "bus.sock");
    daemon = startDaemon({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
    await daemon.untilStderr('"bus.connected"');
    const attached = await attachWhenUp(socket, process.pid);
    const waitArgs = ["bus", "pending", "--channel-session", CC, "--wait"];
    const waiter = join(sb.home, ".eris", "waiters", `${CC}.pid`);
    expect((await sb.run(["bus", "bind", "--channel-session", CC])).status).toBe(0);
    const unsubscribed = await sb.run(waitArgs);
    expect([unsubscribed.status, unsubscribed.stdout]).toEqual([0, ""]);

    expect((await sb.run(["bus", "subscribe", "linear:issue:*", "--session", String(process.pid)])).status).toBe(0);
    const before = readFileSync(waiter, "utf8");
    const older = sb.run(waitArgs, { timeoutMs: 40_000 });
    await until(() => readFileSync(waiter, "utf8") !== before, "the first waiter", BOOT_MS);
    const first = readFileSync(waiter, "utf8");
    const newer = sb.run(waitArgs, { timeoutMs: 40_000 });
    await until(() => readFileSync(waiter, "utf8") !== first, "the newer waiter", BOOT_MS);
    const yielded = await older;
    expect([yielded.status, yielded.stdout]).toEqual([0, ""]);

    const seq = hub.push(busEnvelope(1));
    await nextEvent(attached);
    const woke = await newer;
    expect([woke.status, woke.stdout.startsWith(`event ${seq}\n`)]).toEqual([0, true]);
    const after = await sb.run(["bus", "pending", "--channel-session", CC, "--new"]);
    expect([after.status, after.stdout]).toEqual([0, ""]);
    const refused = await sb.run([...waitArgs, "--wakes"]);
    expect([refused.status, slugOf(refused)]).toEqual([2, "bus-usage"]);
  });

  // admits: boundary-io: the long-lived daemon is often older than the CLI a hook runs; one that refuses the shown mark must leave `--new` listing its channel messages, not exit non-zero and drop them from every PostToolUse
  it("--new against a daemon that refuses the shown mark still lists the channel messages", async () => {
    const socket = join(sb.home, ".eris", "bus.sock");
    mkdirSync(join(sb.home, ".eris"), { recursive: true });
    const seen: string[] = [];
    const answer = (line: string): unknown => {
      const req = JSON.parse(line) as { op: string; shown_to?: string };
      seen.push(req.op);
      if (req.op === "pending" && req.shown_to !== undefined) return { op: "error", code: "bad_request" };
      if (req.op === "channel_pending") return { op: "channel_pending", frames: [JSON.parse(frame(7, "line one"))].map(({ t: _t, ...f }) => f), more: 0 };
      return { op: "error", code: "bad_request" };
    };
    const server = Bun.listen({
      unix: socket,
      socket: { data: (sock, data) => void sock.end(`${JSON.stringify(answer(new TextDecoder().decode(data).trim()))}\n`), open: () => undefined },
    });
    try {
      const listed = await sb.run(["bus", "pending", "--channel-session", CC, "--new"]);
      expect([listed.status, listed.stdout.startsWith("channel c7 · agent.nudge")]).toEqual([0, true]);
      expect(seen).toContain("pending");
    } finally {
      server.stop(true);
    }
  });
});
