/**
 * Who receives which event: `SessionTable` is the pure delivery
 * decision `eris bus run` makes over its attached sessions, so these rules are tested without
 * sockets. A connection is any value; here, a labelled object compared by identity.
 */

import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { parseSubjectPattern } from "eris/bus-contract";
import type { SubjectPattern } from "eris/bus-contract";
import { PATTERNS_PER_SESSION_MAX, SESSIONS_MAX, createSessionTable } from "../plugins/bus/daemon";
import { busEnvelope } from "./helpers/bus-fixtures";
import type { SessionRef } from "../plugins/bus/local-wire";

setDefaultTimeout(60_000);

/** A session ref: keyless unless `key` is given. */
const s = (pid: number, key: string | null = null): SessionRef => ({ pid, key });

interface Conn {
  readonly name: string;
}
const conn = (name: string): Conn => ({ name });

function pattern(raw: string): SubjectPattern {
  const parsed = parseSubjectPattern(raw);
  if (!parsed) throw new Error(`fixture pattern refused: ${raw}`);
  return parsed;
}

const names = (conns: readonly Conn[]): string[] => conns.map((c) => c.name);

describe("SessionTable dispatch", () => {
  // admits: an event reaches a session that never subscribed to it, misses one that did, reaches
  // a session twice, or reaches anyone after it was handled; delivery is runtime state
  it("sends each unhandled event once, to every session with a matching pattern", () => {
    const table = createSessionTable<Conn>();
    const [a, b, c] = [conn("a"), conn("b"), conn("c")];
    table.attach(s(10), a);
    table.attach(s(20), b);
    table.attach(s(30), c);
    expect(table.subscribe(s(10), pattern("linear:issue:ABC-1"))).toBe("ok");
    expect(table.subscribe(s(20), pattern("gh:pr:acme/app#*"))).toBe("ok");
    expect(table.subscribe(s(20), pattern("linear:team:ABC"))).toBe("ok");

    const both = busEnvelope(1, ["linear:issue:ABC-1", "linear:team:ABC"]);
    expect(names(table.dispatch(1, both, false))).toEqual(["a", "b"]);
    expect(table.dispatch(1, both, false)).toEqual([]);

    expect(names(table.dispatch(2, busEnvelope(2, ["gh:pr:acme/app#312"]), false))).toEqual(["b"]);
    expect(table.dispatch(3, busEnvelope(3, ["gh:pr:acme/appx#1"]), false)).toEqual([]);
    expect(table.dispatch(4, busEnvelope(4, ["linear:issue:ABC-1"]), true)).toEqual([]);
  });

  // admits: a catch-up resends what dispatch already pushed (or dispatch resends what catch-up
  // pushed), so a subscriber sees an event twice; the shared sent-set is runtime state
  it("shares one sent-once set between catch-up and dispatch", () => {
    const table = createSessionTable<Conn>();
    table.attach(s(10), conn("a"));
    const p = pattern("linear:issue:*");
    table.subscribe(s(10), p);
    expect(names(table.dispatch(1, busEnvelope(1), false))).toEqual(["a"]);

    const events = [1, 2, 3].map((seq) => ({ seq, envelope: busEnvelope(seq) }));
    const other = { seq: 4, envelope: busEnvelope(4, ["linear:team:ABC"]) };
    expect(table.catchUp(s(10), p, [...events, other]).map((e) => e.seq)).toEqual([2, 3]);
    expect(table.catchUp(s(10), p, events)).toEqual([]);
    expect(table.dispatch(3, busEnvelope(3), false)).toEqual([]);
    expect(table.catchUp(s(99), p, events)).toEqual([]);
  });
});

describe("SessionTable sessions", () => {
  // admits: subscribe/ack bind to the wrong ancestor, or to none when one is attached
  it("resolves the first attached pid in an ancestry", () => {
    const table = createSessionTable<Conn>();
    table.attach(s(100), conn("outer"));
    table.attach(s(200), conn("inner"));
    expect(table.resolve([300, 200, 100, 1], null)).toEqual(s(200));
    expect(table.resolve([300, 100, 1], null)).toEqual(s(100));
    expect(table.resolve([300, 1], null)).toBeNull();
  });

  // admits: a closed connection keeps receiving (a write to a dead socket) or its replacement is
  // detached when the old connection's close lands late; connection identity is runtime state
  it("drops a session's subscriptions with its connection, and a re-attach replaces it", () => {
    const table = createSessionTable<Conn>();
    const [first, second] = [conn("first"), conn("second")];
    table.attach(s(10), first);
    table.subscribe(s(10), pattern("linear:issue:*"));

    expect(table.attach(s(10), second)).toEqual({ replaced: first });
    expect(table.dispatch(1, busEnvelope(1), false)).toEqual([]);
    table.subscribe(s(10), pattern("linear:issue:*"));
    table.detach(first);
    expect(table.resolve([10], null)).toEqual(s(10));
    expect(names(table.dispatch(2, busEnvelope(2), false))).toEqual(["second"]);

    table.detach(second);
    expect(table.resolve([10], null)).toBeNull();
    expect(table.dispatch(3, busEnvelope(3), false)).toEqual([]);
    expect(table.subscribe(s(10), pattern("linear:issue:*"))).toBe("no_session");
  });

  // admits: pending reads a stale or another session's pattern set, so a hook shows events the
  // session never subscribed to; the set is runtime state keyed by pid
  it("lists exactly the patterns a pid's session holds, and none after it detaches", () => {
    const table = createSessionTable<Conn>();
    const mine = conn("mine");
    table.attach(s(10), mine);
    table.attach(s(20), conn("other"));
    table.subscribe(s(10), pattern("linear:issue:*"));
    table.subscribe(s(10), pattern("linear:issue:ABC-1"));
    table.subscribe(s(20), pattern("gh:pr:o/r#1"));
    expect(table.patternsOf(s(10)).map((p) => (p.kind === "exact" ? p.subject : `${p.prefix}*`)).sort()).toEqual(["linear:issue:*", "linear:issue:ABC-1"]);
    expect(table.patternsOf(s(99))).toEqual([]);
    table.detach(mine);
    expect(table.patternsOf(s(10))).toEqual([]);
  });

  // admits: a local process exhausts the daemon's memory with sessions or patterns; the caps are
  // numeric bounds on runtime counts
  it("refuses a session past the cap and a pattern past the per-session cap", () => {
    const table = createSessionTable<Conn>();
    for (let pid = 1; pid <= SESSIONS_MAX; pid++) expect(table.attach(s(pid), conn(`s${pid}`))).toEqual({});
    expect(table.attach(s(SESSIONS_MAX + 1), conn("extra"))).toBe("full");
    expect(table.attach(s(1), conn("s1-again"))).toHaveProperty("replaced");

    for (let n = 1; n <= PATTERNS_PER_SESSION_MAX; n++) {
      expect(table.subscribe(s(2), pattern(`linear:issue:ABC-${n}`))).toBe("ok");
    }
    expect(table.subscribe(s(2), pattern("linear:issue:ABC-1"))).toBe("ok");
    expect(table.subscribe(s(2), pattern("linear:team:ABC"))).toBe("full");
  });

  // admits: [algorithmic] canSubscribe must answer no_session/ok/full without mutating the
  // session's pattern map, or a failed SQLite write leaks the checked pattern into status and pending
  it("canSubscribe checks session existence and cap without mutating patterns", () => {
    const table = createSessionTable<Conn>();
    expect(table.canSubscribe(s(1), pattern("linear:issue:ABC-1"))).toBe("no_session");
    table.attach(s(1), conn("s1"));
    expect(table.canSubscribe(s(1), pattern("linear:issue:ABC-1"))).toBe("ok");
    expect(table.patternsOf(s(1))).toEqual([]);

    for (let n = 1; n <= PATTERNS_PER_SESSION_MAX; n++) {
      expect(table.subscribe(s(1), pattern(`linear:issue:ABC-${n}`))).toBe("ok");
    }
    expect(table.canSubscribe(s(1), pattern("linear:issue:ABC-1"))).toBe("ok");
    expect(table.canSubscribe(s(1), pattern("linear:team:ABC"))).toBe("full");
    expect(table.patternsOf(s(1))).toHaveLength(PATTERNS_PER_SESSION_MAX);
  });
});

describe("SessionTable keyed sessions", () => {
  // admits: two sessions a multi-session host (opencode serve) attaches under its one PID evict
  // each other or share a pattern set, so one session is woken by the other's events; the session
  // map is runtime state
  it("keys sessions by (pid, session_key): two keys under one pid keep separate patterns, and only the same key replaces", () => {
    const table = createSessionTable<Conn>();
    const [a, b, bare] = [conn("a"), conn("b"), conn("bare")];
    expect(table.attach(s(10, "ses_a"), a)).toEqual({});
    expect(table.attach(s(10, "ses_b"), b)).toEqual({});
    expect(table.attach(s(10), bare)).toEqual({});
    table.subscribe(s(10, "ses_a"), pattern("linear:issue:ABC-1"));
    table.subscribe(s(10, "ses_b"), pattern("linear:issue:ABC-2"));

    expect(names(table.dispatch(1, busEnvelope(1, ["linear:issue:ABC-1"]), false))).toEqual(["a"]);
    expect(names(table.dispatch(2, busEnvelope(2, ["linear:issue:ABC-2"]), false))).toEqual(["b"]);
    expect(table.patternsOf(s(10))).toEqual([]);
    expect(table.list()).toEqual([
      { pid: 10, key: "ses_a", patterns: ["linear:issue:ABC-1"] },
      { pid: 10, key: "ses_b", patterns: ["linear:issue:ABC-2"] },
      { pid: 10, key: null, patterns: [] },
    ]);

    const a2 = conn("a2");
    expect(table.attach(s(10, "ses_a"), a2)).toEqual({ replaced: a });
    expect(table.connectionOf(s(10, "ses_b"))).toBe(b);
    expect(table.patternsOf(s(10, "ses_b")).length).toBe(1);
    table.detach(a);
    expect(table.connectionOf(s(10, "ses_a"))).toBe(a2);
  });

  // admits: a keyless verb (the Claude Code shim's) binds to a keyed session sharing its PID, or a
  // keyed verb falls back to the host's keyless session; resolution runs over runtime state
  // admits: a harness whose shell is detached from the attached process (opencode-pty) gets
  // bus-no-session for a session that is attached; resolve is the one place that decides it
  it("falls back to the sole session under a key when the ancestry misses, never for several or keyless", () => {
    const table = createSessionTable<Conn>();
    table.attach(s(100, "ses_a"), conn("a"));
    table.attach(s(200), conn("k"));
    expect(table.resolve([900, 1], "ses_a")).toEqual(s(100, "ses_a"));
    expect(table.resolve([900, 1], null)).toBeNull();
    expect(table.resolve([900, 1], "ses_x")).toBeNull();
    table.attach(s(101, "ses_a"), conn("a2"));
    expect(table.resolve([900, 1], "ses_a")).toBeNull();
    expect(table.resolve([101, 1], "ses_a")).toEqual(s(101, "ses_a"));
  });

  it("resolves the key exactly: a keyless ancestry never lands on a keyed session, nor a keyed one on another key", () => {
    const table = createSessionTable<Conn>();
    table.attach(s(100, "ses_a"), conn("keyed"));
    table.attach(s(200), conn("bare"));
    expect(table.resolve([300, 100, 1], null)).toBeNull();
    expect(table.resolve([300, 100, 1], "ses_a")).toEqual(s(100, "ses_a"));
    expect(table.resolve([300, 200, 100, 1], "ses_a")).toEqual(s(100, "ses_a"));
    expect(table.resolve([300, 200, 100, 1], null)).toEqual(s(200));
    expect(table.resolve([300, 200, 100, 1], "ses_b")).toBeNull();
  });

  // admits: keyed sessions escape the session cap, so one local process exhausts the daemon
  it("counts keyed sessions against SESSIONS_MAX", () => {
    const table = createSessionTable<Conn>();
    for (let n = 1; n <= SESSIONS_MAX; n++) expect(table.attach(s(7, `k${n}`), conn(`k${n}`))).toEqual({});
    expect(table.attach(s(7, "one-more"), conn("extra"))).toBe("full");
    expect(table.attach(s(8), conn("bare"))).toBe("full");
    expect(table.attach(s(7, "k1"), conn("k1-again"))).toHaveProperty("replaced");
  });
});

describe("SessionTable unwatch", () => {
  // admits: unwatching one pattern or --all drops the wrong session's pattern, fails to free a slot below
  // PATTERNS_PER_SESSION_MAX, or continues dispatching events for the removed pattern; session maps are runtime
  it("removes one pattern or all patterns for the target session only and frees cap slots", () => {
    const table = createSessionTable<Conn>();
    const [a, b] = [conn("a"), conn("b")];
    table.attach(s(10, "ses_a"), a);
    table.attach(s(10, "ses_b"), b);
    for (let n = 1; n <= PATTERNS_PER_SESSION_MAX; n++) {
      expect(table.subscribe(s(10, "ses_a"), pattern(`linear:issue:ABC-${n}`))).toBe("ok");
    }
    expect(table.subscribe(s(10, "ses_a"), pattern("linear:team:ABC"))).toBe("full");
    expect(table.subscribe(s(10, "ses_b"), pattern("linear:issue:ABC-1"))).toBe("ok");

    expect(table.unwatch(s(10, "ses_a"), pattern("linear:issue:ABC-1"))).toBe("ok");
    expect(table.unwatch(s(10, "ses_a"), pattern("linear:issue:ABC-1"))).toBe("absent");
    expect(table.unwatch(s(99), pattern("linear:issue:ABC-1"))).toBe("no_session");
    expect(table.subscribe(s(10, "ses_a"), pattern("linear:team:ABC"))).toBe("ok");
    expect(names(table.dispatch(1, busEnvelope(1, ["linear:issue:ABC-1"]), false))).toEqual(["b"]);

    expect(table.unwatchAll(s(99))).toBe("no_session");
    const cleared = table.unwatchAll(s(10, "ses_a"));
    expect(Array.isArray(cleared) && cleared.length).toBe(PATTERNS_PER_SESSION_MAX);
    expect(table.patternsOf(s(10, "ses_a"))).toEqual([]);
    expect(table.patternsOf(s(10, "ses_b")).length).toBe(1);
    expect(names(table.dispatch(2, busEnvelope(2, ["linear:issue:ABC-2"]), false))).toEqual([]);
  });
});

describe("SessionTable sent set", () => {
  // admits: a long-lived session's sent set grows by one seq per event for its whole life; set size is runtime state
  it("forgets a seq once its session acks it, and every seq at or below a prune", () => {
    const table = createSessionTable<Conn>();
    const [a, b] = [conn("a"), conn("b")];
    table.attach(s(10), a);
    table.attach(s(20), b);
    table.subscribe(s(10), pattern("linear:issue:*"));
    table.subscribe(s(20), pattern("linear:issue:*"));
    for (let seq = 1; seq <= 50; seq++) table.dispatch(seq, busEnvelope(seq, ["linear:issue:ABC-1"]), false);
    expect([table.sentCount(s(10)), table.sentCount(s(20))]).toEqual([50, 50]);

    for (let seq = 1; seq <= 50; seq++) table.acked(s(10), seq);
    expect([table.sentCount(s(10)), table.sentCount(s(20))]).toEqual([0, 50]);

    table.forget(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(table.sentCount(s(20))).toBe(10);
    // A seq still held is still sent once: catch-up does not offer it again.
    expect(table.catchUp(s(20), pattern("linear:issue:*"), [{ seq: 45, envelope: busEnvelope(45, ["linear:issue:ABC-1"]) }])).toEqual([]);
    expect(table.sentCount(s(99))).toBe(0);
  });

  // admits: [algorithmic] canUnwatch must answer no_session/ok/absent without mutating the session's
  // pattern map, or a failed SQLite delete leaks the removal into status and pending
  it("canUnwatch reports held, absent and unattached refs without mutating patterns", () => {
    const table = createSessionTable<Conn>();
    expect(table.canUnwatch(s(1), pattern("linear:issue:ABC-1"))).toBe("no_session");
    table.attach(s(1), conn("s1"));
    expect(table.canUnwatch(s(1), pattern("linear:issue:ABC-1"))).toBe("absent");
    table.subscribe(s(1), pattern("linear:issue:ABC-1"));
    expect(table.canUnwatch(s(1), pattern("linear:issue:ABC-1"))).toBe("ok");
    expect(table.patternsOf(s(1))).toHaveLength(1);
  });
});
