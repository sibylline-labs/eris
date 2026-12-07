/**
 * The Claude Code wake bridge: `createClaudeWaker` over a fake
 * `Runner` that answers `claude agents --json` from a mutable active set and records every
 * `claude --bg --resume` argv and env. As observed, a short id opens a picker in a
 * forked copy, a resume on a live session forks a copy, a full UUID on a parked session wakes it.
 */

import { describe, expect, it } from "bun:test";
import type { Runner } from "../src/cli/gateway";
import { createBusLog } from "../plugins/bus/log-events";
import { WAKE_PROMPT, createClaudeWaker, decodeClaudeSessionId } from "../plugins/bus/wake";
import type { ClaudeSessionId } from "../plugins/bus/wake";

type RunResult = Awaited<ReturnType<Runner["run"]>>;

const UUID = "abcdefab-06cc-4a51-9a6e-0b5f1c0d2e3f";
const sid = (raw: string): ClaudeSessionId => {
  const decoded = decodeClaudeSessionId(raw);
  if (decoded === null) throw new Error(`fixture session refused: ${raw}`);
  return decoded;
};

const ok = (stdout: string): RunResult => ({ kind: "ok", code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });

interface Fake {
  readonly runner: Runner;
  readonly resumes: Array<{ readonly argv: readonly string[]; readonly env: Record<string, string | undefined>; readonly cwd: string | undefined }>;
  readonly active: Set<string>;
  agentsCalls: number;
  agentsFail: boolean;
  /** Runs while the resume is in flight (before it settles). */
  duringResume: (() => void) | null;
  /** Runs while `claude agents --json` is in flight. */
  duringAgents: (() => void) | null;
}

function fake(): Fake {
  const f: Fake = {
    resumes: [],
    active: new Set(),
    agentsCalls: 0,
    agentsFail: false,
    duringResume: null,
    duringAgents: null,
    runner: {
      async run(argv, opts) {
        await Promise.resolve();
        if (argv[1] === "agents") {
          f.agentsCalls += 1;
          f.duringAgents?.();
          if (f.agentsFail) return { kind: "spawn-failed", errno: "ENOENT", message: "no claude", stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
          return ok(JSON.stringify([...f.active].map((sessionId) => ({ id: sessionId.slice(0, 8), sessionId, kind: "background", status: "idle" }))));
        }
        f.resumes.push({ argv: [...argv], env: { ...(opts.env ?? {}) }, cwd: opts.cwd });
        f.duringResume?.();
        await new Promise((resolve) => setTimeout(resolve, 5));
        return ok(`note: woke session ${String(argv[3]).slice(0, 8)} with its saved options\n`);
      },
    },
  };
  return f;
}

function waker(f: Fake, wake: { newest: number | null }, opts: { recheckMs?: number; holdMaxMs?: number; env?: Record<string, string> } = {}) {
  const lines: string[] = [];
  const w = createClaudeWaker({
    runner: f.runner,
    newestWake: () => wake.newest,
    cwdOf: () => "/work/repo",
    log: createBusLog((t) => void lines.push(t)),
    env: opts.env ?? { PATH: "/usr/bin" },
    recheckMs: opts.recheckMs ?? 5,
    holdMaxMs: opts.holdMaxMs ?? 1000,
  });
  return { w, lines };
}

const events = (lines: string[]): string[] => lines.map((l) => (JSON.parse(l) as { event: string }).event);

describe("createClaudeWaker", () => {
  // admits: algorithmic: the parked branch must spawn exactly `claude --bg --resume <full uuid> <fixed prompt>`; a short id or a body in argv forks a picker copy or leaks prose
  it("wakes a parked session once with its full uuid and the fixed prompt", async () => {
    const f = fake();
    const { w, lines } = waker(f, { newest: 7 });
    w.wake(sid(UUID));
    await w.whenIdle();
    expect(f.resumes.map((r) => r.argv)).toEqual([["claude", "--bg", "--resume", UUID, WAKE_PROMPT]]);
    expect(f.resumes[0]?.cwd).toBe("/work/repo");
    expect(events(lines)).toContain("bus.wake_resumed");
    w.stop();
  });

  // admits: algorithmic: the lock-race cell: a second resume 200 ms after the first forks a copy, and no type expresses single-flight
  it("two queue frames in flight resume once", async () => {
    const f = fake();
    const wake = { newest: 1 };
    const { w } = waker(f, wake);
    w.wake(sid(UUID));
    wake.newest = 2;
    w.wake(sid(UUID));
    await w.whenIdle();
    expect(f.resumes).toHaveLength(1);
    w.stop();
  });

  // admits: algorithmic: a resume on a live session forks a copy; the hold/recheck timer path must wait for the park
  it("holds a live session, then resumes it once when it parks", async () => {
    const f = fake();
    f.active.add(UUID);
    const { w, lines } = waker(f, { newest: 3 });
    w.wake(sid(UUID));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(f.resumes).toHaveLength(0);
    expect(events(lines)).toContain("bus.wake_held");
    f.active.delete(UUID);
    await w.whenIdle();
    expect(f.resumes).toHaveLength(1);
    w.stop();
  });

  // admits: algorithmic: the session acked through PostToolUse/Stop while the parked check was awaited; a resume then starts a needless turn
  it("does not resume a wake handled while the parked check was in flight", async () => {
    const f = fake();
    const wake: { newest: number | null } = { newest: 4 };
    f.duringAgents = () => {
      wake.newest = null;
    };
    const { w } = waker(f, wake);
    w.wake(sid(UUID));
    await w.whenIdle();
    expect(f.resumes).toHaveLength(0);
    w.stop();
  });

  // admits: algorithmic: a session that parks without acking would otherwise be resumed for the same frame on every wake
  it("does not resume the same newest wake twice", async () => {
    const f = fake();
    const wake = { newest: 9 };
    const { w } = waker(f, wake);
    w.wake(sid(UUID));
    await w.whenIdle();
    w.wake(sid(UUID));
    await w.whenIdle();
    expect(f.resumes).toHaveLength(1);
    wake.newest = 10;
    w.wake(sid(UUID));
    await w.whenIdle();
    expect(f.resumes).toHaveLength(2);
    w.stop();
  });

  // admits: algorithmic: a wake() during resuming must coalesce into one re-check after it settles, not a second spawn
  it("a wake during resuming coalesces into one re-check", async () => {
    const f = fake();
    const wake = { newest: 1 };
    const { w } = waker(f, wake, { recheckMs: 3, holdMaxMs: 15 });
    f.duringResume = () => {
      // The resumed session is live now, and two newer frames arrive while the resume runs.
      f.duringResume = null;
      f.active.add(UUID);
      wake.newest = 2;
      w.wake(sid(UUID));
      w.wake(sid(UUID));
    };
    w.wake(sid(UUID));
    await w.whenIdle();
    expect(f.resumes).toHaveLength(1);
    expect(f.agentsCalls).toBeGreaterThanOrEqual(2);
    w.stop();
  });

  // admits: algorithmic: an interactive session never parks; the hold must end rather than poll forever
  it("ends a hold after holdMaxMs", async () => {
    const f = fake();
    f.active.add(UUID);
    const { w, lines } = waker(f, { newest: 1 }, { recheckMs: 3, holdMaxMs: 15 });
    w.wake(sid(UUID));
    await w.whenIdle();
    expect(f.resumes).toHaveLength(0);
    expect(events(lines)).toContain("bus.wake_expired");
    w.stop();
  });

  // admits: boundary-io: a daemon started inside a Claude session inherits CLAUDECODE and CLAUDE_CODE_*, and the resumed claude then runs as a nested session
  it("resumes with an env free of CLAUDECODE, CLAUDE_CODE_*, CLAUDE_JOB_DIR and CLAUDE_PID, and of the daemon starter's mandate", async () => {
    const f = fake();
    const env = { PATH: "/usr/bin", HOME: "/h", CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "x", CLAUDE_JOB_DIR: "/j", CLAUDE_PID: "9", ERIS_MANDATE: "another session's" };
    const { w } = waker(f, { newest: 1 }, { env });
    w.wake(sid(UUID));
    await w.whenIdle();
    const childEnv = f.resumes[0]?.env ?? {};
    expect(Object.keys(childEnv).filter((k) => k.startsWith("CLAUDE")).sort()).toEqual([]);
    expect(childEnv.ERIS_MANDATE).toBeUndefined();
    expect(childEnv.PATH).toBe("/usr/bin");
    expect(childEnv.HOME).toBe("/h");
    w.stop();
  });

  // admits: boundary-io: a missing or failing `claude` binary must not be read as "parked" and trigger a resume
  it("logs and does not resume when claude agents fails", async () => {
    const f = fake();
    f.agentsFail = true;
    const { w, lines } = waker(f, { newest: 1 });
    w.wake(sid(UUID));
    await w.whenIdle();
    expect(f.resumes).toHaveLength(0);
    expect(events(lines)).toContain("bus.wake_failed");
    w.stop();
  });
});

describe("decodeClaudeSessionId", () => {
  // admits: algorithmic: a short id or an uppercase id opens a picker in a forked copy; only the full lowercase UUID may reach a resume
  it("admits only a full lowercase uuid", () => {
    expect(decodeClaudeSessionId(UUID)).toBe(sid(UUID));
    for (const bad of ["abcdefab", UUID.toUpperCase(), `${UUID}x`, "ses_abc", ""]) expect(decodeClaudeSessionId(bad)).toBeNull();
  });
});
