/**
 * `eris bus pull` from outside: the real `eris` entrypoint as a child process
 * (tests/helpers/blackbox.ts) against the loopback hub (tests/helpers/bus-hub.ts) standing in for
 * the gateway. What a caller sees is the oracle: exit status, stdout and stderr apart, the upgrade
 * and the frames the hub received (`hub.acks`, `hub.replays`, per-machine cursors), and the files
 * left on disk. The pure selection helpers are unit-tested at the end.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import * as Result from "effect/Result";
import { attachSession } from "../plugins/bus/client";
import type { BusSession } from "../plugins/bus/client";
import { decodeBusEnvelope } from "eris/bus-contract";
import type { BusEnvelope } from "eris/bus-contract";
import { PULL_SCAN_MAX } from "../plugins/bus/pull";
import { noFilter, parseSince, selectEvents } from "../plugins/bus/verb-pull";
import { busEnvelope } from "./helpers/bus-fixtures";
import { startBusHub } from "./helpers/bus-hub";
import type { BusHub } from "./helpers/bus-hub";
import { sandbox } from "./helpers/blackbox";
import type { Run, Sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const BOOT_MS = 20_000;

let sb: Sandbox;
let hub: BusHub;
let token: string;
const sessions: BusSession[] = [];

const slugOf = (r: Run): string | undefined => /^slug: (\S+)$/m.exec(r.stderr)?.[1];
const login = (): Record<string, string> => ({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url });
const now = (): string => new Date().toISOString().replace(/\.\d+Z$/, "Z");

/** A contract-valid envelope stamped `at` (default now), for subjects and trust as given. */
function envelope(n: number, opts: { subjects?: string[]; at?: string; trust?: "operator" | "external" } = {}): BusEnvelope {
  return Result.getOrThrow(
    decodeBusEnvelope({ ...busEnvelope(n, opts.subjects), occurred_at: opts.at ?? now(), actor_trust: opts.trust ?? "operator" }),
  );
}

function seed(count: number, make: (n: number) => BusEnvelope = (n) => envelope(n)): void {
  for (let n = 1; n <= count; n++) hub.push(make(n), { deliver: false });
}

function lockPid(dir: string): number | null {
  try {
    const pid = Number(readFileSync(join(dir, "bus.lock", "pid"), "utf8").trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

beforeEach(() => {
  sb = sandbox("eris-bus-pull-");
  hub = startBusHub();
  token = `sib_test_${randomBytes(16).toString("hex")}`;
});

afterEach(async () => {
  for (const s of sessions.splice(0)) s.close();
  const pid = lockPid(join(sb.home, ".eris"));
  if (pid !== null && pid !== process.pid) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
    await Bun.sleep(100);
  }
  hub.stop();
  sb.cleanup();
});

describe("eris bus pull", () => {
  // admits: the read-only claim end to end. Whether a pull with no daemon prints the newest rows, sends no ack,
  // leaves the log's cursor where the hub put it and creates no daemon file is only visible from the hub's side.
  it("with no daemon prints the 5 newest events oldest first, acks nothing and creates no bus file", async () => {
    seed(12);
    const r = await sb.run(["bus", "pull", "--limit", "5"], { env: login(), timeoutMs: BOOT_MS });
    expect(r.status, r.stderr).toBe(0);
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines[0]?.split(/\s+/)).toEqual(["SEQ", "AT", "EVENT", "SUBJECT", "ACTOR"]);
    expect(lines.slice(1).map((l) => l.split(/\s+/)[0])).toEqual(["8", "9", "10", "11", "12"]);
    expect(lines[1]?.split(/\s+/).slice(2)).toEqual(["linear.issue", "update", "linear:issue:ABC-8", "operator"]);
    expect(hub.upgrades).toHaveLength(1);
    expect(hub.upgrades[0]?.authorization).toBe(`Bearer ${token}`);
    expect(hub.upgrades[0]?.machine ?? "").toMatch(/^pull-[a-z0-9-]+$/);
    expect(hub.replays).toEqual([7]);
    expect(hub.acks).toEqual([]);
    expect(hub.cursor(hub.upgrades[0]?.machine ?? "")).toBe(12);
    for (const f of ["bus.sock", "bus.sqlite", "bus.lock"]) expect(existsSync(join(sb.home, ".eris", f))).toBe(false);
  });

  // admits: the json path is a machine contract: each line must decode as bus-envelope@1 and the filters (subject,
  // since duration) must drop what they should; only a real decode of the child's stdout shows that.
  it("filters by subject and --since duration and prints one bus-envelope@1 per line with --output json", async () => {
    hub.push(envelope(1, { subjects: ["linear:issue:ABC-3758"], at: "2026-01-01T00:00:00Z" }), { deliver: false });
    hub.push(envelope(2, { subjects: ["linear:issue:ABC-3758"] }), { deliver: false });
    hub.push(envelope(3, { subjects: ["linear:issue:ABC-9"] }), { deliver: false });
    hub.push(envelope(4, { subjects: ["linear:issue:ABC-3758", "linear:team:ABC"] }), { deliver: false });
    const r = await sb.run(["bus", "pull", "linear:issue:ABC-3758", "--since", "1h", "--output", "json"], { env: login(), timeoutMs: BOOT_MS });
    expect(r.status, r.stderr).toBe(0);
    const lines = r.stdout.trimEnd().split("\n");
    const decoded = lines.map((l) => Result.getOrThrow(decodeBusEnvelope(JSON.parse(l))));
    expect(decoded.map((e) => e.delivery_id)).toEqual(["delivery-2", "delivery-4"]);
    expect(hub.acks).toEqual([]);
  });

  // admits: a glob, --type and --action are each a client-side filter over the same rows; the scan note on stderr must
  // appear exactly when a filtered pull did not fill --limit and older rows exist, which is a runtime property of the hub's head.
  it("filters by glob, --type and --action, and says on stderr when the scan did not reach the start", async () => {
    for (let n = 1; n <= 3; n++) hub.push(envelope(n, { subjects: [`gh:pr:o/r#${n}`] }), { deliver: false });
    for (let n = 4; n <= 6; n++) hub.push(envelope(n), { deliver: false });
    const byType = await sb.run(["bus", "pull", "--type", "linear.issue", "--action", "update"], { env: login(), timeoutMs: BOOT_MS });
    expect(byType.stdout.trimEnd().split("\n").slice(1).map((l) => l.split(/\s+/)[0])).toEqual(["1", "2", "3", "4", "5", "6"]);
    const glob = await sb.run(["bus", "pull", "gh:pr:*", "--limit", "2"], { env: login(), timeoutMs: BOOT_MS });
    expect(glob.stdout.trimEnd().split("\n").slice(1).map((l) => l.split(/\s+/)[0])).toEqual(["2", "3"]);
    expect(glob.stderr).not.toContain("older events were not searched");
    expect(hub.acks).toEqual([]);
  });

  // admits: a push that races the replay request reaches the same socket as a live frame and again in the page; the
  // child must print each seq once. Only the hub's ordering of those frames (a fixture hook) produces it.
  it("prints a row once when a live push races its replay page", async () => {
    seed(10);
    hub.beforeReplay = () => {
      hub.beforeReplay = null;
      hub.push(envelope(11));
    };
    const r = await sb.run(["bus", "pull", "--limit", "3"], { env: login(), timeoutMs: BOOT_MS });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trimEnd().split("\n").slice(1).map((l) => l.split(/\s+/)[0])).toEqual(["9", "10", "11"]);
  });

  // admits: a log longer than one page must be paged with the bounded loop; a floor-pruned log must start above the floor.
  it("pages a log longer than one replay page and starts above the floor", async () => {
    seed(250);
    hub.prune(100);
    const r = await sb.run(["bus", "pull", "gh:*", "--limit", "200"], { env: login(), timeoutMs: BOOT_MS });
    expect(r.status, r.stderr).toBe(0);
    expect(hub.replays).toEqual([100, 200]);
    expect(r.stderr).toContain("no matching events");
    const all = await sb.run(["bus", "pull", "--since", "1m", "--limit", "200", "--output", "json"], { env: login(), timeoutMs: BOOT_MS });
    // 250 rows minus the 100 the floor dropped: 150 remain, all inside the scan window.
    expect(all.stdout.trimEnd().split("\n")).toHaveLength(150);
    expect(PULL_SCAN_MAX).toBe(2000);
  });

  // admits: the scan note must appear exactly when a filtered pull stopped at the scan cap with rows left unsearched, and not
  // when a --since duration was fully covered; both depend on the hub's head and the rows' timestamps at runtime.
  it("notes on stderr a filtered scan that hit the cap, and stays quiet when --since was fully covered", async () => {
    seed(2100, (n) => envelope(n, { at: "2026-01-01T00:00:00Z" }));
    const capped = await sb.run(["bus", "pull", "gh:*"], { env: login(), timeoutMs: BOOT_MS });
    expect(capped.status, capped.stderr).toBe(0);
    expect(capped.stderr).toContain("scanned events 101 to 2100; older events were not searched");
    expect(hub.replays).toHaveLength(20);
    hub.replays.length = 0;
    const covered = await sb.run(["bus", "pull", "--since", "1h"], { env: login(), timeoutMs: BOOT_MS });
    expect(covered.status, covered.stderr).toBe(0);
    expect(covered.stderr).toContain("no matching events");
    expect(covered.stderr).not.toContain("older events were not searched");
    expect(hub.replays).toHaveLength(20);
  }, 60_000);

  // admits: a hub whose head moves while the scan pages leaves `more` true on the last allowed page; the pull must end
  // there with the rows it has (exit 0) and not fail bus-hub-unreachable. Only a hub that grows its log mid-scan shows it.
  it("ends a filtered scan cleanly when the hub still has more rows at the page cap", async () => {
    seed(2100, (n) => envelope(n, { at: "2026-01-01T00:00:00Z" }));
    hub.beforeReplay = () => {
      if (hub.replays.length !== 20) return;
      hub.beforeReplay = null;
      hub.push(envelope(2101), { deliver: false });
    };
    const r = await sb.run(["bus", "pull", "gh:*", "--limit", "3"], { env: login(), timeoutMs: BOOT_MS });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).not.toContain("bus-hub-unreachable");
    expect(hub.replays).toHaveLength(20);
  }, 60_000);

  // admits: A tenant raising `replayed.floor` above the scan start (withheld rows) must not hide the hint that
  // older events were not searched; the hint keys off the log's own floor from `hello`, which only a hub that answers the two differently shows.
  it("still notes unsearched older events when replayed.floor is raised above the scan start", async () => {
    seed(2100, (n) => envelope(n, { at: "2026-01-01T00:00:00Z" }));
    hub.replayedFloor = 250;
    const r = await sb.run(["bus", "pull", "gh:*"], { env: login(), timeoutMs: BOOT_MS });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain("scanned events 101 to 2100; older events were not searched");
  }, 60_000);

  // admits: an external actor's event is data. The table must carry only the enumerated fields; the url and facts, which
  // come from the source, are not printed.
  it("shows an external-actor event as enumerated columns only", async () => {
    hub.push(envelope(1, { trust: "external" }), { deliver: false });
    const r = await sb.run(["bus", "pull"], { env: login(), timeoutMs: BOOT_MS });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.split("\n")[1]?.trimEnd().endsWith("external")).toBe(true);
    expect(r.stdout).not.toContain("https://");
    expect(r.stdout).not.toContain("state_type");
  });

  // admits: A pull beside a live daemon must not replace its hub socket (a distinct machine id),
  // must not move the daemon's cursor, and must leave its stored events unacked for a session: that is hub and daemon state together.
  it("beside a running daemon leaves its cursor, its socket and a subscribed session's pending events alone", async () => {
    const run = await sb.run(["bus", "run", "--detach"], { env: login(), timeoutMs: BOOT_MS });
    expect(run.status, run.stderr).toBe(0);
    const daemonMachine = hub.upgrades.at(-1)?.machine ?? "";
    const cursorBefore = hub.cursor(daemonMachine);
    const attached = await attachSession(join(sb.home, ".eris", "bus.sock"), process.pid);
    if (Result.isFailure(attached)) throw new Error(`attach failed: ${JSON.stringify(attached.failure)}`);
    sessions.push(attached.success);
    expect((await sb.run(["bus", "subscribe", "linear:issue:*", "--session", String(process.pid)], { env: login() })).status).toBe(0);
    for (let n = 1; n <= 3; n++) hub.push(envelope(n));
    await hub.until(() => hub.cursor(daemonMachine) === hub.head(), "the daemon to ack its stored events");
    const acksBefore = [...hub.acks];

    const r = await sb.run(["bus", "pull", "--limit", "3"], { env: login(), timeoutMs: BOOT_MS });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trimEnd().split("\n")).toHaveLength(4);
    expect(hub.acks).toEqual(acksBefore);
    // The hub hears of the pull's socket closing only after the pull has exited.
    await hub.until(() => hub.connected() === 1, "the pull's socket to close, leaving the daemon's");
    expect(hub.cursor(daemonMachine)).toBe(hub.head());
    expect(cursorBefore).not.toBeNull();

    const pending = await sb.run(["bus", "pending", "--session", String(process.pid)], { env: login(), timeoutMs: BOOT_MS });
    expect(pending.status, pending.stderr).toBe(0);
    expect(pending.stdout.match(/^event \d+$/gm)).toHaveLength(3);
  }, 60_000);
});

describe("eris bus pull refusals", () => {
  // admits: each named refusal must print its slug and exit 3 with nothing on stdout; which failure the child maps a
  // hub's answer to is runtime behaviour of the upgrade error, which only a real child against a refusing hub shows.
  it.each([
    ["a refused token (401)", 401, "eris-login-required"],
    ["no bus scope (403)", 403, "bus-pull-forbidden"],
    ["no bus product (404)", 404, "bus-pull-forbidden"],
    ["a hub in trouble (503)", 503, "bus-hub-unreachable"],
  ])("%s fails %s", async (_label, status, slug) => {
    hub.refuseUpgrade = status;
    const r = await sb.run(["bus", "pull"], { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, slug, ""]);
    expect(r.stderr).toContain("fix: ");
    expect(r.stderr).not.toContain(token);
  });

  // admits: a hub that is not there, one that closes mid-replay, and a missing login are three different runtime paths to a refusal.
  it("fails bus-hub-unreachable for a dead host and for a hub that drops the socket before the replay ends, and eris-login-required with no login", async () => {
    const dead = await sb.run(["bus", "pull"], { env: { ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: "http://127.0.0.1:9" }, timeoutMs: BOOT_MS });
    expect([dead.status, slugOf(dead), dead.stdout]).toEqual([3, "bus-hub-unreachable", ""]);
    seed(5);
    hub.beforeReplay = () => hub.drop();
    const dropped = await sb.run(["bus", "pull"], { env: login(), timeoutMs: BOOT_MS });
    expect([dropped.status, slugOf(dropped), dropped.stdout]).toEqual([3, "bus-hub-unreachable", ""]);
    const none = await sb.run(["bus", "pull"], { env: { ERIS_YAKS_URL: hub.url }, timeoutMs: BOOT_MS });
    expect([none.status, slugOf(none), none.stdout]).toEqual([3, "eris-login-required", ""]);
  });

  // admits: a refused pattern and a refused flag must stop before any upgrade, which the hub's upgrade log shows.
  it.each([
    ["a pattern that is a bare star", ["bus", "pull", "*"], 3, "bus-bad-pattern"],
    ["a --limit over 200", ["bus", "pull", "--limit", "500"], 2, "bus-usage"],
    ["a --limit of zero", ["bus", "pull", "--limit", "0"], 2, "bus-usage"],
    ["a --since that is neither seq nor duration", ["bus", "pull", "--since", "yesterday"], 2, "bus-usage"],
    ["an unknown --type", ["bus", "pull", "--type", "slack.message"], 2, "bus-usage"],
    ["an unknown --action", ["bus", "pull", "--action", "explode"], 2, "bus-usage"],
  ])("%s fails %s before any connect", async (_label, argv, status, slug) => {
    const r = await sb.run(argv, { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([status, slug, ""]);
    expect(hub.upgrades).toEqual([]);
  });
});

describe("pull is listed", () => {
  // admits: The usage page is built at runtime from the dispatcher and the docs are prose; neither a type nor a lint sees one of them lose the verb.
  it("appears in eris bus --help, docs/BUS.md and docs/ERRORS.md", async () => {
    const help = await sb.run(["bus", "--help"], { timeoutMs: BOOT_MS });
    expect(help.stdout).toContain("pull [<subject|glob>]");
    const bus = readFileSync(join(import.meta.dir, "..", "docs", "BUS.md"), "utf8");
    const errors = readFileSync(join(import.meta.dir, "..", "docs", "ERRORS.md"), "utf8");
    expect(bus).toContain("\n### pull\n");
    for (const slug of ["bus-pull-forbidden", "bus-hub-unreachable"]) expect(errors).toContain(`\n### ${slug}\n`);
  });
});

describe("pull selection", () => {
  // admits: the duration/seq grammar is a parser with edge cases; a table pins each accepted and refused spelling.
  it("parses --since as a seq or a duration and refuses everything else", () => {
    expect(parseSince("4200")).toEqual({ kind: "seq", seq: 4200 });
    expect(parseSince("90s")).toEqual({ kind: "duration", ms: 90_000 });
    expect(parseSince("2h")).toEqual({ kind: "duration", ms: 7_200_000 });
    expect(parseSince("3d")).toEqual({ kind: "duration", ms: 259_200_000 });
    for (const bad of ["", "0", "-5", "1.5h", "5w", "h", "1h30m", "0s"]) expect(parseSince(bad)).toBeNull();
  });

  // admits: the newest-N-oldest-first rule must hold when the input arrives unsorted.
  it("keeps the newest limit matching events, oldest first", () => {
    const events = [5, 1, 4, 2, 3].map((seq) => ({ seq, envelope: envelope(seq) }));
    expect(selectEvents(events, noFilter, 3).map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(selectEvents(events, { ...noFilter, type: "gh.pull_request" }, 3)).toEqual([]);
  });
});

describe("eris bus pull proxy", () => {
  // admits: Bun's WebSocket ignores https_proxy/HTTPS_PROXY unless passed explicitly as `proxy`,
  // so `eris bus pull` in an egress-proxied sandbox fails to reach the gateway; observed at the
  // CONNECT tunnel a loopback proxy receives when https_proxy is set vs omitted.
  it("tunnels through https_proxy / HTTPS_PROXY when set and omits proxy when unset", async () => {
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
    try {
      for (const env of [
        { https_proxy: proxyUrl, HTTPS_PROXY: undefined },
        { https_proxy: undefined, HTTPS_PROXY: proxyUrl },
      ]) {
        tunnels.length = 0;
        const r = await sb.run(["bus", "pull"], {
          env: { ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: "https://gw.example.invalid", ...env },
          timeoutMs: BOOT_MS,
        });
        expect([r.status, slugOf(r), r.stdout]).toEqual([3, "bus-hub-unreachable", ""]);
        expect(tunnels).toEqual(["CONNECT gw.example.invalid:443 HTTP/1.1"]);
      }

      tunnels.length = 0;
      const unset = await sb.run(["bus", "pull"], {
        env: { ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: "https://gw.example.invalid", https_proxy: undefined, HTTPS_PROXY: undefined },
        timeoutMs: BOOT_MS,
      });
      expect([unset.status, slugOf(unset), unset.stdout]).toEqual([3, "bus-hub-unreachable", ""]);
      expect(tunnels).toEqual([]);
    } finally {
      proxy.close();
    }
  });
});
