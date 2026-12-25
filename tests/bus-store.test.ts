/**
 * `~/.eris/bus.sqlite`: the store `eris bus run` writes every pushed
 * event to before it acks, and that `ackable` reads to find the contiguous stored prefix the hub
 * ack may claim. Real `bun:sqlite` files in a fresh temp directory per test.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { parseSubjectPattern } from "eris/bus-contract";
import type { SubjectPattern } from "eris/bus-contract";
import { BusMachineId } from "eris/bus-contract";
import { LocalChannelFrame } from "../plugins/bus/local-wire";
import type { SessionRef } from "../plugins/bus/local-wire";
import { openBusStore } from "../plugins/bus/store";
import type { BusStore } from "../plugins/bus/store";
import { busEnvelope } from "./helpers/bus-fixtures";

setDefaultTimeout(60_000);

/** A session ref: keyless unless `key` is given. */
const s = (pid: number, key: string | null = null): SessionRef => ({ pid, key });
const seqs = (store: BusStore, ref: SessionRef): number[] => store.unhandledMatching([pattern("linear:issue:*")], 10, ref).map((e) => e.seq);

let root: string;
let dbPath: string;
const open: BusStore[] = [];

function openStore(options?: Parameters<typeof openBusStore>[1]): BusStore {
  const store = openBusStore(dbPath, options);
  open.push(store);
  return store;
}

function pattern(raw: string): SubjectPattern {
  const parsed = parseSubjectPattern(raw);
  if (!parsed) throw new Error(`fixture pattern refused: ${raw}`);
  return parsed;
}

const mode = (path: string): number => statSync(path).mode & 0o777;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "eris-bus-store-"));
  dbPath = join(root, "home", ".eris", "bus.sqlite");
});

afterEach(() => {
  for (const store of open.splice(0)) store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("openBusStore", () => {
  // admits: the event log (the operator's workspace activity) is readable by other local users;
  // file modes are runtime, and SQLite creates the -wal file itself
  it("creates the directory 0700 and the database and its WAL 0600", () => {
    const store = openStore();
    store.insert(1, busEnvelope(1));
    expect(mode(join(root, "home", ".eris"))).toBe(0o700);
    expect(mode(dbPath)).toBe(0o600);
    expect(mode(`${dbPath}-wal`)).toBe(0o600);
  });

  // admits: boundary-io: during a handover the old daemon still writes while the new one opens the store; a
  // lock it cannot wait out (SQLITE_BUSY) ends the new daemon. Only a second process holds a real file lock.
  it("opens and writes while another process is writing", async () => {
    openStore().insert(1, busEnvelope(1));
    const writer = Bun.spawn(
      [process.execPath, "-e", `
        const { openBusStore } = await import(${JSON.stringify(join(import.meta.dir, "..", "plugins", "bus", "store.ts"))});
        const store = openBusStore(${JSON.stringify(dbPath)});
        process.stdout.write("up");
        for (const end = Date.now() + 20_000; Date.now() < end; ) store.orphanAll(new Date().toISOString());
      `],
      { stdin: "ignore", stdout: "pipe", stderr: "inherit" },
    );
    try {
      const up = await writer.stdout.getReader().read();
      expect(new TextDecoder().decode(up.value)).toBe("up");
      for (let i = 0; i < 300; i++) {
        const store = openBusStore(dbPath);
        try {
          store.markHandled(1, s(100 + i));
        } finally {
          store.close();
        }
      }
      expect(writer.exitCode).toBeNull();
    } finally {
      writer.kill("SIGKILL");
      await writer.exited;
    }
  });

  // admits: a reopen re-runs or skips the migration and loses rows or the machine id, so a
  // restarted `bus run` re-dispatches handled events or names a new machine to the hub
  it("keeps rows, handled marks, the hub position and the machine id across a reopen", () => {
    const first = openStore({ hostname: "box" });
    first.insert(1, busEnvelope(1));
    first.insert(2, busEnvelope(2));
    first.markHandled(1, s(4242));
    first.setHubPosition(2, 5);
    const id = first.machineId();
    first.close();
    open.splice(0);

    const second = openStore({ hostname: "other-box" });
    expect(second.machineId()).toBe(id);
    expect(second.hubPosition()).toEqual({ cursor: 2, head: 5 });
    expect(second.markHandled(1, s(4242))).toBe("already");
    expect(seqs(second, s(4242))).toEqual([2]);
  });
});

describe("BusStore events", () => {
  // admits: a re-pushed seq or a replayed delivery is stored (and so dispatched) twice; the
  // dedupe is the table's keys, a runtime property
  it("inserts a seq once and refuses a second row with the same delivery id", () => {
    const store = openStore();
    expect(store.insert(1, busEnvelope(1))).toEqual({ inserted: true });
    expect(store.insert(1, busEnvelope(1))).toEqual({ inserted: false });
    expect(store.insert(2, busEnvelope(1))).toEqual({ inserted: false });
    expect(store.insert(2, busEnvelope(2))).toEqual({ inserted: true });
  });

  // admits: `eris bus ack` reports success for an id the store never saw, or one session's ack
  // hides the event from another session's catch-up and pending (the ack is per session);
  // handled state is runtime
  it("marks an event handled per session: an ack in A leaves it unhandled for B and for A's other keys", () => {
    const store = openStore();
    store.insert(1, busEnvelope(1));
    store.insert(2, busEnvelope(2));
    expect(store.markHandled(7, s(4242))).toBe("unknown");
    expect(store.markHandled(1, s(4242))).toBe("handled");
    expect(store.markHandled(1, s(4242))).toBe("already");
    expect(seqs(store, s(4242))).toEqual([2]);
    expect(seqs(store, s(4243))).toEqual([1, 2]);
    expect(seqs(store, s(4242, "ses_a"))).toEqual([1, 2]);
    expect(store.markHandled(1, s(4243))).toBe("handled");
    expect(store.markHandled(2, s(4242, "ses_a"))).toBe("handled");
    expect(seqs(store, s(4242, "ses_a"))).toEqual([1]);
    expect(seqs(store, s(4242))).toEqual([2]);
  });

  // admits: catch-up sends the oldest rows instead of the most recent, sends them newest-first, or
  // ignores the pattern; ordering and filtering are runtime
  it("returns the newest matching unhandled rows, oldest first", () => {
    const store = openStore();
    for (let seq = 1; seq <= 6; seq++) store.insert(seq, busEnvelope(seq, seq % 2 === 0 ? ["linear:team:ABC"] : [`linear:issue:ABC-${seq}`]));
    const got = store.unhandledMatching([pattern("linear:team:ABC")], 2, s(1));
    expect(got.map((e) => e.seq)).toEqual([4, 6]);
    expect(got[1]?.envelope).toEqual(busEnvelope(6, ["linear:team:ABC"]));
    expect(store.unhandledMatching([pattern("gh:*")], 10, s(1))).toEqual([]);
  });
});

describe("BusStore ackable", () => {
  // admits: the hub ack claims a seq that never reached SQLite (MAX cursor erases it from the hub's
  // replay point), or stops short of a contiguous stored run; a property of stored keys
  it.each([
    ["nothing stored", [], 0, 0],
    ["a contiguous run", [1, 2, 3], 0, 3],
    ["a gap stalls at the seq before it", [1, 2, 4, 5], 0, 2],
    ["a run above the cursor", [3, 4], 2, 4],
    ["the next seq missing", [4, 5], 2, 2],
    ["rows only below the cursor", [1, 2], 5, 5],
  ] as const)("%s", (_name, seqs, cursor, expected) => {
    const store = openStore();
    for (const seq of seqs) store.insert(seq, busEnvelope(seq));
    expect(store.ackable(cursor)).toBe(expected);
  });
});

describe("BusStore machine id", () => {
  // admits: a minted id the hub refuses (bad_request on every connect), or one that changes per
  // start so the hub resets the cursor to head and pending events are skipped
  it("mints <host-slug>-<8 hex> once, valid as a BusMachineId", () => {
    const store = openStore({ hostname: "Ana's MacBook Pro.local" });
    const id = store.machineId();
    expect(id).toMatch(/^ana-s-macbook-pro-local-[0-9a-f]{8}$/);
    expect(Result.isSuccess(Schema.decodeUnknownResult(BusMachineId)(id))).toBe(true);
    expect(store.machineId()).toBe(id);

    const other = openBusStore(join(root, "elsewhere", "bus.sqlite"), { hostname: "..." });
    open.push(other);
    expect(other.machineId()).toMatch(/^host-[0-9a-f]{8}$/);
  });
});

describe("BusStore session rows", () => {
  // admits: a session's patterns or acks leak to another key under the same pid, or survive the
  // session's own close, a dead pid or the restore window, so a reused (pid, key) inherits acks and
  // an event it needs is hidden; the row lifecycle is runtime
  it("keeps patterns and acks per (pid, key), through the orphan, adopt, expire, drop and prune lifecycle", () => {
    const store = openStore();
    store.insert(1, busEnvelope(1));
    store.savePattern(s(10, "ses_a"), "linear:issue:ABC-1");
    store.savePattern(s(10), "linear:issue:ABC-2");
    store.markHandled(1, s(10, "ses_a"));
    expect(store.patternsOf(s(10, "ses_a"), "1970-01-01T00:00:00.000Z")).toEqual(["linear:issue:ABC-1"]);
    expect(store.patternsOf(s(10), "1970-01-01T00:00:00.000Z")).toEqual(["linear:issue:ABC-2"]);

    // A restart orphans every row; a re-attach inside the window adopts its own and keeps its acks.
    store.orphanAll("2026-11-11T10:00:00.000Z");
    store.adopt(s(10, "ses_a"));
    expect(store.expireOrphans("2026-11-11T10:20:00.000Z")).toBeGreaterThan(0);
    expect(store.patternsOf(s(10), "1970-01-01T00:00:00.000Z")).toEqual([]);
    expect(store.patternsOf(s(10, "ses_a"), "1970-01-01T00:00:00.000Z")).toEqual(["linear:issue:ABC-1"]);
    expect(seqs(store, s(10, "ses_a"))).toEqual([]);

    // The session's own close forgets its acks: the same (pid, key) attaching later starts clean.
    store.dropSession(s(10, "ses_a"));
    expect(store.patternsOf(s(10, "ses_a"), "1970-01-01T00:00:00.000Z")).toEqual([]);
    expect(seqs(store, s(10, "ses_a"))).toEqual([1]);

    // Orphaned acks past the window expire with their patterns.
    store.markHandled(1, s(11));
    store.orphanAll("2026-11-11T11:00:00.000Z");
    store.expireOrphans("2026-11-11T11:20:00.000Z");
    expect(seqs(store, s(11))).toEqual([1]);

    // A dead pid's keyless acks are pruned with its patterns; a live one's stay. A keyed session's rows
    // outlive its pid: its key may re-attach under a new pid, and they expire with the window.
    store.markHandled(1, s(12, "k"));
    store.markHandled(1, s(14));
    store.markHandled(1, s(13));
    expect(store.pruneDead((pid) => pid === 13)).toBe(1);
    expect(seqs(store, s(14))).toEqual([1]);
    expect(seqs(store, s(12, "k"))).toEqual([]);
    expect(seqs(store, s(13))).toEqual([]);
  });

  // admits: an `opencode serve` restart re-attaches each `ses_…` key under a new pid; only the key's orphaned rows inside the window may move (a live session's rows under another pid, or expired ones, must not), and a row the new pid already holds wins.
  it("adoptKey moves a key's orphaned rows to the new pid, inside the window only", () => {
    const store = openStore();
    store.insert(1, busEnvelope(1));
    store.insert(2, busEnvelope(2));
    store.savePattern(s(20, "ses_a"), "linear:issue:ABC-1");
    store.markHandled(1, s(20, "ses_a"));
    store.savePattern(s(30, "ses_b"), "linear:issue:ABC-2");
    store.orphanSession(s(20, "ses_a"), "2026-11-13T10:00:00.000Z");
    // The new pid already acked seq 1 itself: the moved duplicate must not collide.
    store.markHandled(1, s(21, "ses_a"));
    store.adoptKey(s(21, "ses_a"), "2026-11-13T09:55:00.000Z");
    expect(store.patternsOf(s(21, "ses_a"), "2026-11-13T09:55:00.000Z")).toEqual(["linear:issue:ABC-1"]);
    expect(seqs(store, s(21, "ses_a"))).toEqual([2]);
    expect(store.patternsOf(s(20, "ses_a"), "1970-01-01T00:00:00.000Z")).toEqual([]);
    // Adopted rows are live: a later expire leaves them.
    expect(store.expireOrphans("2026-11-13T12:00:00.000Z")).toBe(0);
    // A live session's rows are never taken; an orphan past the window is not adopted.
    store.adoptKey(s(31, "ses_b"), "1970-01-01T00:00:00.000Z");
    expect(store.patternsOf(s(31, "ses_b"), "1970-01-01T00:00:00.000Z")).toEqual([]);
    store.orphanSession(s(30, "ses_b"), "2026-11-13T10:00:00.000Z");
    store.adoptKey(s(31, "ses_b"), "2026-11-13T10:30:00.000Z");
    expect(store.patternsOf(s(31, "ses_b"), "1970-01-01T00:00:00.000Z")).toEqual([]);
  });

  // admits: an upgrade from a schema-2 store loses the live acker's marks or its patterns, or
  // keeps the machine-global column so a stale reader hides events; the migration is SQL on a file
  it("migrates a schema-2 store: the acker keeps its marks as a keyless session, others see the event, patterns survive", () => {
    mkdirSync(join(root, "home", ".eris"), { recursive: true, mode: 0o700 });
    const legacy = new Database(dbPath, { create: true, strict: true });
    legacy.run(`CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      INSERT INTO meta (k, v) VALUES ('schema', '2');
      CREATE TABLE events (seq INTEGER PRIMARY KEY, delivery_id TEXT NOT NULL UNIQUE, envelope TEXT NOT NULL, received_at TEXT NOT NULL, handled_at TEXT, handled_by INTEGER);
      CREATE TABLE session_patterns (pid INTEGER NOT NULL, pattern TEXT NOT NULL, saved_at TEXT NOT NULL, orphaned_at TEXT, PRIMARY KEY (pid, pattern));`);
    const row = legacy.query("INSERT INTO events (seq, delivery_id, envelope, received_at, handled_at, handled_by) VALUES (?, ?, ?, ?, ?, ?)");
    row.run(1, busEnvelope(1).delivery_id, JSON.stringify(busEnvelope(1)), "2026-11-11T09:00:00.000Z", "2026-11-11T09:01:00.000Z", 4242);
    row.run(2, busEnvelope(2).delivery_id, JSON.stringify(busEnvelope(2)), "2026-11-11T09:00:00.000Z", null, null);
    legacy.run("INSERT INTO session_patterns (pid, pattern, saved_at) VALUES (77, 'linear:issue:*', '2026-11-11T09:00:00.000Z')");
    legacy.close();

    const store = openStore();
    expect(store.markHandled(1, s(4242))).toBe("already");
    expect(seqs(store, s(4242))).toEqual([2]);
    expect(seqs(store, s(4243))).toEqual([1, 2]);
    expect(store.patternsOf(s(77), "1970-01-01T00:00:00.000Z")).toEqual(["linear:issue:*"]);
    store.close();
    open.splice(0);

    const check = new Database(dbPath, { readonly: true });
    const columns = check.query<{ name: string }, []>("PRAGMA table_info(events)").all().map((c) => c.name);
    const schema = check.query<{ v: string }, []>("SELECT v FROM meta WHERE k = 'schema'").get();
    check.close();
    expect(columns).toEqual(["seq", "delivery_id", "envelope", "received_at"]);
    expect(schema?.v).toBe("5");
  });
});

describe("indexed pattern queries and retention", () => {
  // admits: pending parses and decodes every unhandled row in the store, once per pattern, to find
  // the few that match; call counts are runtime
  it("decodes only the rows it returns, however many rows do not match", () => {
    const store = openStore();
    for (let n = 1; n <= 1000; n++) store.insert(n, busEnvelope(n, [`gh:pr:o/r#${n}`]));
    for (let n = 1001; n <= 1003; n++) store.insert(n, busEnvelope(n, ["linear:issue:ABC-1"]));
    const parse = spyOn(JSON, "parse");
    try {
      const got = store.unhandledMatching([pattern("linear:issue:*"), pattern("logfire:*")], 10, s(1));
      expect(got.map((e) => e.seq)).toEqual([1001, 1002, 1003]);
      expect(parse.mock.calls.length).toBeLessThanOrEqual(3);
    } finally {
      parse.mockRestore();
    }
  });

  // admits: a prefix pattern matches a subject that only shares leading bytes up to a different
  // character, misses one with a longer tail, or the union over patterns double-counts an event
  it("answers every pattern in one query, newest first within the limit, and counts each event once", () => {
    const store = openStore();
    store.insert(1, busEnvelope(1, ["linear:issue:ABC-1", "linear:team:ABC"]));
    store.insert(2, busEnvelope(2, ["linear:issue:ABC-2"]));
    store.insert(3, busEnvelope(3, ["gh:pr:o/r#3"]));
    store.insert(4, busEnvelope(4, ["linear:issue:ABC-44"]));
    const both = [pattern("linear:issue:ABC-4*"), pattern("linear:team:ABC")];
    expect(store.unhandledMatching(both, 10, s(1)).map((e) => e.seq)).toEqual([1, 4]);
    expect(store.countUnhandled(both, s(1))).toBe(2);
    expect(store.unhandledMatching(both, 1, s(1)).map((e) => e.seq)).toEqual([4]);
    store.markHandled(4, s(1));
    expect(store.countUnhandled(both, s(1))).toBe(1);
    expect(store.countUnhandled(both, s(2))).toBe(2);
    expect(store.unhandledMatching([], 10, s(1))).toEqual([]);
  });

  // admits: `status` marks a stuck session from this timestamp; it must name the oldest event the session has not
  // handled (not the newest, not another session's), and be null once nothing is pending
  it("names when the oldest unhandled event was stored, and null when none waits", () => {
    const store = openStore();
    const p = [pattern("linear:issue:*")];
    expect(store.oldestUnhandledAt(p, s(1))).toBeNull();
    store.insert(1, busEnvelope(1, ["linear:issue:ABC-1"]));
    store.insert(2, busEnvelope(2, ["linear:issue:ABC-2"]));
    const first = store.oldestUnhandledAt(p, s(1));
    expect(first !== null && Number.isFinite(Date.parse(first))).toBe(true);
    store.markHandled(1, s(1));
    store.markHandled(2, s(1));
    expect([store.oldestUnhandledAt(p, s(1)), store.oldestUnhandledAt([], s(2))]).toEqual([null, null]);
    expect(store.oldestUnhandledAt(p, s(2))).toBe(first);
  });

  // admits: retention deletes rows above the hub-acked seq (a hole ackable then stalls on), keeps
  // pruned events' subjects or marks, or never deletes at all; SQL on a file
  it("prunes only a prefix at or below the acked seq, past the kept count or the age, with its subjects and marks", () => {
    let clock = new Date("2026-01-01T00:00:00.000Z");
    const store = openStore({ now: () => clock });
    for (let n = 1; n <= 10; n++) store.insert(n, busEnvelope(n, ["linear:issue:ABC-1"]));
    store.markHandled(2, s(1));
    clock = new Date("2026-03-01T00:00:00.000Z");
    for (let n = 11; n <= 12; n++) store.insert(n, busEnvelope(n, ["linear:issue:ABC-1"]));

    // By count: keep the newest 8 of 12, but never past the acked seq 3.
    expect(store.prune({ upTo: 3, keep: 8, before: "2025-01-01T00:00:00.000Z" })).toEqual([1, 2, 3]);
    expect(seqs(store, s(1))).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(store.ackable(3)).toBe(12);
    // By age: rows received before Feb go, up to the acked seq.
    expect(store.prune({ upTo: 12, keep: 1000, before: "2026-02-01T00:00:00.000Z" })).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(seqs(store, s(1))).toEqual([11, 12]);
    expect(store.prune({ upTo: 12, keep: 1000, before: "2025-01-01T00:00:00.000Z" })).toEqual([]);
    store.close();
    open.splice(0);

    const check = new Database(dbPath, { readonly: true });
    const left = (t: string): number => check.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${t} WHERE seq <= 10`).get()?.n ?? -1;
    expect([left("events"), left("event_subjects"), left("handled")]).toEqual([0, 0, 0]);
    expect(check.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM event_subjects").get()?.n).toBe(2);
    check.close();
  });

  // admits: a shown mark that is shared across sessions, hides the event from a plain listing, or outlives its event or its binding either re-injects an event every tool call or silently drops one a session never saw; SQL on a file
  it("shows an event once per channel session, leaves it unhandled, and forgets the mark with the event or the binding", () => {
    const store = openStore();
    const both = [pattern("linear:issue:*")];
    for (let n = 1; n <= 3; n++) store.insert(n, busEnvelope(n));
    const ids = (shownTo?: string): number[] => store.unhandledMatching(both, 10, s(1), shownTo).map((e) => e.seq);

    expect([ids("sess-a"), store.countUnhandled(both, s(1), "sess-a")]).toEqual([[1, 2, 3], 3]);
    store.markShown("sess-a", [1, 2]);
    store.markShown("sess-a", [2]);
    expect([ids("sess-a"), store.countUnhandled(both, s(1), "sess-a"), ids("sess-b"), ids()]).toEqual([[3], 1, [1, 2, 3], [1, 2, 3]]);

    store.dropChannelBinding("sess-a");
    expect(ids("sess-a")).toEqual([1, 2, 3]);

    store.markShown("sess-b", [1, 2, 3]);
    expect(store.prune({ upTo: 2, keep: 0, before: "2999-01-01T00:00:00.000Z" })).toEqual([1, 2]);
    store.close();
    open.splice(0);
    const check = new Database(dbPath, { readonly: true });
    expect(check.query<{ seq: number }, []>("SELECT seq FROM event_shown ORDER BY seq").all().map((r) => r.seq)).toEqual([3]);
    check.close();
  });

  // admits: retention deletes an event a session subscribed to and never handled (the session then
  // never sees it), or keeps one every session has handled; the kept patterns are runtime rows
  it("never prunes an event a kept session pattern still waits on, live or orphaned", () => {
    const store = openStore();
    for (let n = 1; n <= 6; n++) store.insert(n, busEnvelope(n, [n % 2 === 0 ? "linear:issue:ABC-1" : "gh:pr:o/r#1"]));
    store.savePattern(s(1), "linear:issue:*");
    store.savePattern(s(2, "k"), "linear:issue:ABC-1");
    store.markHandled(2, s(1));
    store.markHandled(2, s(2, "k"));
    store.markHandled(4, s(1));
    // Seq 4 waits on s(2,"k"); 6 waits on both; 2 is handled by both; odd seqs match no pattern.
    expect(store.prune({ upTo: 6, keep: 0, before: "2000-01-01T00:00:00.000Z" })).toEqual([1, 2, 3, 5]);
    store.orphanAll("2026-11-13T00:00:00.000Z");
    expect(store.prune({ upTo: 6, keep: 0, before: "2000-01-01T00:00:00.000Z" })).toEqual([]);
    store.dropSession(s(2, "k"));
    expect(store.prune({ upTo: 6, keep: 0, before: "2000-01-01T00:00:00.000Z" })).toEqual([4]);
    expect(seqs(store, s(1))).toEqual([6]);
  });

  // admits: an envelope this eris cannot decode keeps its place in pending's page and its count, so
  // pending shows fewer than it could and `more` never reaches 0; a stored row is runtime data
  it("drops an undecodable envelope from the index and fills the page from older rows", () => {
    const store = openStore();
    for (let n = 1; n <= 4; n++) store.insert(n, busEnvelope(n, ["linear:issue:ABC-1"]));
    store.close();
    open.splice(0);
    const raw = new Database(dbPath, { strict: true });
    raw.run("UPDATE events SET envelope = ? WHERE seq IN (3, 4)", [JSON.stringify({ subjects: ["linear:issue:ABC-1"] })]);
    raw.close();

    const again = openStore();
    const p = [pattern("linear:issue:*")];
    expect(again.unhandledMatching(p, 2, s(1)).map((e) => e.seq)).toEqual([1, 2]);
    expect(again.countUnhandled(p, s(1))).toBe(2);
    expect(again.ackable(0)).toBe(4);
  });
});

describe("BusStore savePatternFromNow", () => {
  const FROM_NOW = pattern("linear:issue:*");
  const EPOCH = "1970-01-01T00:00:00.000Z";

  // admits: [boundary-io] a failure part-way through the --from-now batch leaves the pattern saved with half the backlog
  // handled, so a retry or a restart replays an arbitrary suffix of old events; commit atomicity is
  // SQLite behaviour behind the store, a fault injected from a second connection is the only way to reach it
  it("commits the pattern and every handled row together, or none of them", () => {
    const store = openStore();
    for (let seq = 1; seq <= 5; seq++) store.insert(seq, busEnvelope(seq));
    const side = new Database(dbPath);
    side.run("CREATE TRIGGER boom BEFORE INSERT ON handled WHEN NEW.seq = 3 BEGIN SELECT RAISE(ABORT, 'boom'); END");
    side.close();

    expect(() => store.savePatternFromNow(s(10), "linear:issue:*", FROM_NOW)).toThrow();
    expect(store.patternsOf(s(10), EPOCH)).toEqual([]);
    expect(seqs(store, s(10))).toEqual([1, 2, 3, 4, 5]);
  });

  // admits: [algorithmic] the batch grows a per-event cost that blows the daemon's 5 s request deadline on a long-lived
  // store; wall time against a realistic row count is the only signal
  it("handles an 80k-row backlog for one session inside the request deadline, and no other session's", () => {
    const store = openStore();
    const raw = new Database(dbPath);
    const insert = raw.query("INSERT INTO events (seq, delivery_id, envelope, received_at) VALUES (?, ?, ?, ?)");
    const insertSubject = raw.query("INSERT INTO event_subjects (subject, seq) VALUES (?, ?)");
    raw.transaction(() => {
      for (let seq = 1; seq <= 80_000; seq++) {
        insert.run(seq, `d-${seq}`, JSON.stringify(busEnvelope(seq)), EPOCH);
        insertSubject.run("linear:issue:ABC-1", seq);
      }
    })();
    raw.close();

    const started = performance.now();
    store.savePatternFromNow(s(10), "linear:issue:*", FROM_NOW);
    expect(performance.now() - started).toBeLessThan(5000);
    expect(store.patternsOf(s(10), EPOCH)).toEqual(["linear:issue:*"]);
    expect(seqs(store, s(10))).toEqual([]);
    expect(seqs(store, s(11))).toHaveLength(10);
  });
});

describe("BusStore removePattern / clearPatterns", () => {
  const EPOCH = "1970-01-01T00:00:00.000Z";

  // admits: unwatch deletes handled marks alongside session_patterns (re-delivering acked events on future
  // subscribes) or deletes another session's rows; SQLite delete predicates are runtime state
  it("removes one or all session_patterns for one session while keeping handled acks and peer sessions", () => {
    const store = openStore();
    store.insert(1, busEnvelope(1, ["linear:issue:ABC-1"]));
    store.insert(2, busEnvelope(2, ["linear:issue:ABC-2"]));
    store.savePattern(s(10, "ses_a"), "linear:issue:ABC-1");
    store.savePattern(s(10, "ses_a"), "linear:issue:ABC-2");
    store.savePattern(s(10, "ses_b"), "linear:issue:ABC-1");
    store.markHandled(1, s(10, "ses_a"));

    store.removePattern(s(10, "ses_a"), "linear:issue:ABC-1");
    expect(store.patternsOf(s(10, "ses_a"), EPOCH)).toEqual(["linear:issue:ABC-2"]);
    expect(store.patternsOf(s(10, "ses_b"), EPOCH)).toEqual(["linear:issue:ABC-1"]);
    expect(store.markHandled(1, s(10, "ses_a"))).toBe("already");

    store.clearPatterns(s(10, "ses_a"));
    expect(store.patternsOf(s(10, "ses_a"), EPOCH)).toEqual([]);
    expect(store.patternsOf(s(10, "ses_b"), EPOCH)).toEqual(["linear:issue:ABC-1"]);
    expect(store.markHandled(1, s(10, "ses_a"))).toBe("already");
  });
});

describe("BusStore skipped tombstones", () => {
  // admits: boundary-io: prune deleting a skipped tombstone inside the kept window drops ackable
  // over that window, while failing to prune below cut leaks tombstones; SQL queries are runtime
  it("counts skipped seqs in ackable, reports missingBetween, and prunes skipped at cut rather than upTo", () => {
    const store = openStore();
    for (const seq of [1, 3, 4, 5, 7, 8, 9, 10, 11, 12]) store.insert(seq, busEnvelope(seq));
    store.skip(2, "refused");
    store.skip(2, "refused"); // repeat is a no-op
    store.skip(6, "refused");
    expect(store.ackable(0)).toBe(12);
    expect(store.missingBetween(0, 12)).toEqual([]);

    store.insert(14, busEnvelope(14));
    expect(store.missingBetween(10, 15)).toEqual([13, 15]);

    // Keep newest 8 of [1..14] -> cut = 6; wait: with 1..12 only, keep=8 -> cut=4:
    // Use another store for exact upTo=12, keep=8 case so seq 6 stays inside kept [5..12].
    store.close();
    open.splice(0);

    const db2Path = join(root, "home", ".eris", "bus2.sqlite");
    const store2 = openBusStore(db2Path);
    open.push(store2);
    for (const seq of [1, 3, 4, 5, 7, 8, 9, 10, 11, 12]) store2.insert(seq, busEnvelope(seq));
    store2.skip(2, "refused");
    store2.skip(6, "refused");

    expect(store2.prune({ upTo: 12, keep: 8, before: "2000-01-01T00:00:00.000Z" })).toEqual([1, 3, 4]);
    expect(store2.ackable(4)).toBe(12);
    store2.close();
    open.splice(0);

    const check = new Database(db2Path, { readonly: true });
    const skipped = check.query<{ seq: number }, []>("SELECT seq FROM skipped ORDER BY seq").all().map((r) => r.seq);
    check.close();
    expect(skipped).toEqual([6]);
  });

  // admits: boundary-io: prune's newest ignoring the newest skipped tombstone, so a log whose head is a
  // tombstone is judged against a stale event head and keeps rows it should cut
  it("measures keep from a skipped tombstone newer than the newest event", () => {
    const store = openStore();
    for (const seq of [1, 2, 3, 4]) store.insert(seq, busEnvelope(seq));
    store.skip(10, "refused");
    expect(store.prune({ upTo: 100, keep: 3, before: "2000-01-01T00:00:00.000Z" })).toEqual([1, 2, 3, 4]);
  });
});

describe("channel bindings and frames", () => {
  const SESSION = "abcdefab-06cc-4a51-9a6e-0b5f1c0d2e3f";
  const frame = (c_seq: number, delivery: "queue" | "steer" | "context"): LocalChannelFrame =>
    Schema.decodeUnknownSync(LocalChannelFrame)({
      c_seq,
      session: SESSION,
      from: "operator",
      sent_at: "2026-11-18T01:00:00.000Z",
      message: { channel: "bus-channel@1", kind: "agent.nudge", to: `session:${SESSION}`, delivery, body: `body ${c_seq}`, reply_to: null },
    });
  const at = (minute: number): string => new Date(Date.UTC(2026, 10, 18, 1, minute)).toISOString();

  // admits: boundary-io: the (session, c_seq) key and the surfaced stamp are what keep a re-pushed frame from waking twice and stop PostToolUse re-injecting it
  it("stores a frame once and serves all, new (marking it shown) and wakes", () => {
    const store = openStore();
    store.bindChannel({ t: "session_attach", session: SESSION, runtime: "claude-code" }, "/w", at(0), null);
    expect(store.insertChannelFrame(frame(1, "context"), at(1)).inserted).toBe(true);
    expect(store.insertChannelFrame(frame(2, "queue"), at(1)).inserted).toBe(true);
    expect(store.insertChannelFrame(frame(2, "queue"), at(2)).inserted).toBe(false);
    expect(store.newestWake(SESSION)).toBe(2);
    expect(store.channelPending(SESSION, "wakes", 8, at(3)).frames.map((f) => f.c_seq)).toEqual([2]);
    expect(store.channelPending(SESSION, "new", 8, at(3)).frames.map((f) => f.c_seq)).toEqual([1, 2]);
    expect(store.channelPending(SESSION, "new", 8, at(4))).toEqual({ frames: [], total: 0 });
    expect(store.channelPending(SESSION, "all", 8, at(4)).frames.map((f) => f.c_seq)).toEqual([1, 2]);
    expect(store.markChannelHandled(SESSION, 2, at(5))).toBe("handled");
    expect(store.markChannelHandled(SESSION, 2, at(6))).toBe("already");
    expect(store.markChannelHandled(SESSION, 9, at(6))).toBe("unknown");
    expect(store.newestWake(SESSION)).toBeNull();
    expect(store.channelPending(SESSION, "all", 8, at(7)).total).toBe(1);
  });

  // admits: boundary-io: a binding must survive a daemon restart (a parked session still needs its wake) and expire 24 h after its last bind, its push PID surviving a PID-less rebind and its last_active_at never moving back; the tables and columns must not raise meta.schema, so a reverted eris still opens the store
  it("keeps a binding across a reopen, refreshes it on bind, expires it, and leaves meta.schema alone", () => {
    const first = openStore();
    const schemaBefore = new Database(dbPath).query<{ v: string }, []>("SELECT v FROM meta WHERE k = 'schema'").get()?.v;
    first.bindChannel({ t: "session_attach", session: SESSION, runtime: "claude-code", caller_session: "tpm-1" }, "/w", at(0), 4401);
    first.setChannelPatterns(SESSION, ["repo:acme/app"]);
    first.close();
    open.splice(0);
    const second = openStore();
    expect(second.channelBinding(SESSION)).toEqual({
      attach: { t: "session_attach", session: SESSION, runtime: "claude-code", caller_session: "tpm-1" },
      cwd: "/w",
      patterns: ["repo:acme/app"],
      seenAt: at(0),
      pid: 4401,
      lastActiveAt: at(0),
    });
    second.bindChannel({ t: "session_attach", session: SESSION, runtime: "claude-code" }, null, at(30), null);
    expect(second.channelBinding(SESSION)?.cwd).toBe("/w");
    expect([second.channelBinding(SESSION)?.pid, second.channelBinding(SESSION)?.lastActiveAt]).toEqual([4401, at(30)]);
    second.touchChannel(SESSION, at(20));
    expect(second.channelBinding(SESSION)?.lastActiveAt).toBe(at(30));
    expect(second.channelBinding(SESSION)?.patterns).toEqual(["repo:acme/app"]);
    expect(second.expireChannel(at(10))).toEqual([]);
    expect(second.channelBindings(at(0)).map((b) => b.attach.session)).toEqual([SESSION]);
    expect(second.expireChannel(at(31))).toEqual([SESSION]);
    expect(second.channelBinding(SESSION)).toBeNull();
    const schemaAfter = new Database(dbPath).query<{ v: string }, []>("SELECT v FROM meta WHERE k = 'schema'").get()?.v;
    expect(schemaAfter).toBe(schemaBefore);
  });

  // admits: boundary-io: unshownWakeCounts must exclude context frames, surfaced wakes and handled wakes across sessions; SQL predicate semantics over channel_frames are runtime-only
  it("counts only unhandled unsurfaced waking frames per session", () => {
    const store = openStore();
    const OTHER = "ses_other";
    const otherFrame = (c_seq: number, delivery: "queue" | "steer" | "context"): LocalChannelFrame =>
      Schema.decodeUnknownSync(LocalChannelFrame)({
        c_seq,
        session: OTHER,
        from: "operator",
        sent_at: "2026-11-18T01:00:00.000Z",
        message: { channel: "bus-channel@1", kind: "agent.nudge", to: `session:${OTHER}`, delivery, body: `body ${c_seq}`, reply_to: null },
      });
    store.insertChannelFrame(frame(1, "context"), at(1));
    store.insertChannelFrame(frame(2, "queue"), at(2));
    store.insertChannelFrame(frame(3, "steer"), at(3));
    store.insertChannelFrame(otherFrame(10, "queue"), at(4));

    expect(Object.fromEntries(store.unshownWakeCounts())).toEqual({ [SESSION]: 2, [OTHER]: 1 });

    store.markChannelSurfaced(SESSION, 2, at(5));
    expect(Object.fromEntries(store.unshownWakeCounts())).toEqual({ [SESSION]: 1, [OTHER]: 1 });

    store.markChannelHandled(SESSION, 3, at(6));
    expect(Object.fromEntries(store.unshownWakeCounts())).toEqual({ [OTHER]: 1 });

    store.dropChannelBinding(OTHER);
    expect(Object.fromEntries(store.unshownWakeCounts())).toEqual({});
  });
});
