/**
 * The channel-flag reader: which command lines count as Claude Code started with no channel
 * flag, and the stuck-session mark `eris bus status` adds.
 */

import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawn } from "node:child_process";
import { commandOf, startedWithoutChannelFlag } from "../plugins/bus/channel-flag";
import { wakeSettings } from "../plugins/loop/claude";
import { STUCK_PENDING_MS, stuckNote } from "../plugins/bus/verb-status";

setDefaultTimeout(60_000);

describe("startedWithoutChannelFlag", () => {
  // admits: the warning must fire only for a Claude Code command with no channel flag; a wrong match warns a user whose
  // channel works (a flagged launch), a loop session whose hook wakes it, or a session that is not Claude Code at all.
  it.each([
    ["claude --dangerously-skip-permissions", true],
    ["/Users/me/.local/bin/claude", true],
    ["node /opt/claude --resume abc", true],
    ["claude --dangerously-load-development-channels plugin:eris-bus@market", false],
    ["claude --channels plugin:eris-bus@market --resume x", false],
    ["claude --channels=plugin:eris-bus@market", false],
    [`claude --session-id abc --model opus ${wakeSettings().join(" ")} Loop tpm`, false],
    ['claude --settings {"hooks":{}} run eris bus pending --wait', true],
    ["opencode serve --port 4096", false],
    ["bun test ./tests/foo.test.ts", false],
    ["/usr/bin/claudette --help", false],
  ])("%s -> %p", (command, expected) => {
    expect(startedWithoutChannelFlag(command)).toBe(expected);
  });
});

describe("stuckNote", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  // admits: a session is marked only when events wait past the bound; a mark on a busy session is noise operators learn to ignore.
  it("marks a session whose oldest unhandled event is past the bound, and only then", () => {
    const old = new Date(now - STUCK_PENDING_MS - 1000).toISOString();
    const fresh = new Date(now - 1000).toISOString();
    expect(stuckNote(8, old, now)).toBe("\tidle with 8 pending, oldest 10m01s old");
    expect([stuckNote(8, fresh, now), stuckNote(0, old, now), stuckNote(undefined, undefined, now), stuckNote(3, undefined, now)]).toEqual(["", "", "", ""]);
  });
});

describe("commandOf", () => {
  // admits: [boundary-io] ps is the observation the warning rests on; a process started as `claude` must read back as such.
  it("reads the command line of a live process, and null for a dead PID", async () => {
    const child = spawn("bash", ["-c", "exec -a claude sleep 30"], { stdio: "ignore" });
    try {
      await Bun.sleep(300);
      const command = commandOf(child.pid!);
      expect(command !== null && startedWithoutChannelFlag(command)).toBe(true);
    } finally {
      child.kill();
    }
    await Bun.sleep(200);
    expect(commandOf(child.pid!)).toBeNull();
  });
});
