/**
 * `eris bus roster`: the real `eris` entrypoint as a child process
 * (tests/helpers/blackbox.ts) against a real in-process `startBus` daemon in the sandbox's bus
 * directory, whose hub is the loopback stand-in (tests/helpers/bus-hub.ts). The hub pushes the
 * `roster` frame by hand, as the hub does after `hello` and on every attach or detach.
 *
 * What a caller sees is the oracle: exit status, slug, stdout. The verb only reads the daemon's
 * cached roster: it never starts a daemon, and a roster from a previous hub connection is never
 * served.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { startBus } from "../plugins/bus/daemon";
import type { BusHandle } from "../plugins/bus/daemon";
import { startBusHub } from "./helpers/bus-hub";
import type { BusHub } from "./helpers/bus-hub";
import { sandbox } from "./helpers/blackbox";
import type { Run, Sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const BOOT_MS = 20_000;
const IDENTITY = { version: "v9.9.9", build: "build-a", exe: "/opt/eris/bin/eris" } as const;

const FULL = {
  session: "ses_full",
  runtime: "opencode",
  agent: "scout",
  repo: "acme/app",
  issue: "ABC-5031",
  lane: "bus",
  caller_session: "tpm-1",
  state: "busy",
  attached_at: "2026-11-18T18:00:00.000Z",
} as const;
const BARE = { session: "ses_bare", runtime: "claude-code", caller_session: null, state: "idle", attached_at: "2026-11-18T18:01:00.000Z" } as const;

let sb: Sandbox;
let hub: BusHub;
let token: string;
let daemon: BusHandle | null = null;
let logText = "";

const slugOf = (r: Run): string | undefined => /^slug: (\S+)$/m.exec(r.stderr)?.[1];
const login = (): Record<string, string> => ({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
const roster = (args: string[] = []): Promise<Run> => sb.run(["bus", "roster", ...args], { env: login(), timeoutMs: BOOT_MS });
const connectedCount = (): number => logText.split("\n").filter((l) => l.includes('"event":"bus.connected"')).length;

async function until(check: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}; log:\n${logText}`);
    await Bun.sleep(20);
  }
}

async function startDaemon(): Promise<BusHandle> {
  daemon = await Effect.runPromise(
    startBus({
      dir: join(sb.home, ".eris"),
      identity: IDENTITY,
      login: { url: hub.url, token },
      stderr: (chunk) => {
        logText += chunk;
      },
      backoff: () => 10,
      hostname: "test-host",
    }),
  );
  return daemon;
}

beforeEach(() => {
  sb = sandbox("eris-bus-roster-");
  hub = startBusHub();
  token = `sib_test_${randomBytes(16).toString("hex")}`;
  logText = "";
});

afterEach(async () => {
  await daemon?.stop();
  daemon = null;
  hub.stop();
  sb.cleanup();
});

describe("eris bus roster", () => {
  // admits: integration: with no daemon the verb must fail with the slug that names the fix, and must
  // not start one (a fresh daemon holds no roster, so starting one could only print a wrong "empty").
  it("fails bus-roster-unavailable with no daemon and starts nothing", async () => {
    const r = await roster();
    expect([r.status, slugOf(r), r.stdout]).toEqual([1, "bus-roster-unavailable", ""]);
    expect(existsSync(join(sb.home, ".eris", "bus.lock"))).toBe(false);
    expect(hub.upgrades).toEqual([]);
  });

  // admits: integration: the roster the hub pushed must reach the operator through the daemon's cache and
  // the bus.sock reply, one TSV line per session with `-` for an absent field, and as one JSON object.
  it("prints the hub's last roster as TSV lines and as one JSON object", async () => {
    await startDaemon();
    await until(() => connectedCount() === 1, "the daemon to connect");
    hub.sendRaw(JSON.stringify({ t: "roster", sessions: [FULL, BARE] }));
    let text: Run;
    const end = Date.now() + BOOT_MS;
    do {
      text = await roster();
    } while (text.status !== 0 && Date.now() < end);
    expect([text.status, text.stdout]).toEqual([
      0,
      "ses_full\topencode\tbusy\tscout\tABC-5031\tacme/app\tbus\ttpm-1\t2026-11-18T18:00:00.000Z\t-\n" +
        "ses_bare\tclaude-code\tidle\t-\t-\t-\t-\t-\t2026-11-18T18:01:00.000Z\t-\n",
    ]);
    const json = await roster(["--output", "json"]);
    expect(json.status).toBe(0);
    const parsed = JSON.parse(json.stdout) as { received_at: string; sessions: unknown[] };
    expect(parsed.sessions).toEqual([FULL, BARE]);
    expect(Number.isNaN(Date.parse(parsed.received_at))).toBe(false);
  });

  // admits: algorithmic: --active-within keeps only sessions whose last_active_at is inside the window; a session with none, or an older one, is out, and the TSV carries last_active_at last so positional readers keep their columns
  it("--active-within filters on last_active_at", async () => {
    await startDaemon();
    await until(() => connectedCount() === 1, "the daemon to connect");
    const recent = new Date(Date.now() - 30 * 60_000).toISOString();
    const stale = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    const ACTIVE = { ...BARE, session: "ses_active", agent: "tpm", last_active_at: recent };
    const STALE = { ...BARE, session: "ses_stale", agent: "tpm", last_active_at: stale };
    hub.sendRaw(JSON.stringify({ t: "roster", sessions: [ACTIVE, STALE, BARE] }));
    let text: Run;
    const end = Date.now() + BOOT_MS;
    do {
      text = await roster(["--active-within", "2h"]);
    } while (text.status !== 0 && Date.now() < end);
    expect([text.status, text.stdout]).toEqual([0, `ses_active\tclaude-code\tidle\ttpm\t-\t-\t-\t-\t2026-11-18T18:01:00.000Z\t${recent}\n`]);
    const json = await roster(["--active-within", "4h", "--output", "json"]);
    expect((JSON.parse(json.stdout) as { sessions: unknown[] }).sessions).toEqual([ACTIVE, STALE]);
    const bad = await roster(["--active-within", "8d"]);
    expect([bad.status, slugOf(bad)]).toEqual([2, "bus-usage"]);
  });

  // admits: integration: a roster cached on a dropped hub connection must not be served after the
  // reconnect (sessions may have gone while the link was down); the reconnect's `hello` clears it.
  it("fails bus-roster-unavailable after a reconnect until the hub pushes a fresh roster", async () => {
    await startDaemon();
    await until(() => connectedCount() === 1, "the daemon to connect");
    hub.sendRaw(JSON.stringify({ t: "roster", sessions: [BARE] }));
    let first: Run;
    const end = Date.now() + BOOT_MS;
    do {
      first = await roster();
    } while (first.status !== 0 && Date.now() < end);
    expect(first.status).toBe(0);
    hub.drop();
    await until(() => connectedCount() === 2, "the daemon to reconnect");
    const r = await roster();
    expect([r.status, slugOf(r), r.stdout]).toEqual([1, "bus-roster-unavailable", ""]);
  });

  // admits: integration: a daemon whose hub link is down holds no live roster; the verb must say so
  // rather than print an empty or stale list.
  it("fails bus-roster-unavailable while the daemon's hub link is not connected", async () => {
    hub.refuseUpgrade = 503;
    await startDaemon();
    const r = await roster();
    expect([r.status, slugOf(r), r.stdout]).toEqual([1, "bus-roster-unavailable", ""]);
    expect(r.stderr).toContain("connecting");
  });
});
