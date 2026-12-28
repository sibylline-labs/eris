/**
 * `eris bus register`: the real `eris` entrypoint as a child process
 * (tests/helpers/blackbox.ts) against a real in-process `startBus` daemon in the sandbox's bus
 * directory, whose hub is the loopback stand-in (tests/helpers/bus-hub.ts). The session comes from the
 * runtime's env, as a skill step in Claude Code or OpenCode runs it; what the hub receives is the
 * oracle.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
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
const CC = "6a1d2c3e-4f50-4a61-8b72-9c83d4e5f601";

let sb: Sandbox;
let hub: BusHub;
let token: string;
let daemon: BusHandle | null = null;
let logText = "";

const slugOf = (r: Run): string | undefined => /^slug: (\S+)$/m.exec(r.stderr)?.[1];
const register = (args: string[], env: Record<string, string>): Promise<Run> =>
  sb.run(["bus", "register", ...args], { env: { ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url, ...env }, timeoutMs: BOOT_MS });
const attachesOf = (session: string) => hub.memberFrames.filter((f) => f.t === "session_attach" && f.session === session);

async function startDaemon(): Promise<void> {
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
  const end = Date.now() + 5000;
  while (!logText.includes('"event":"bus.connected"')) {
    if (Date.now() > end) throw new Error(`the daemon never connected; log:\n${logText}`);
    await Bun.sleep(20);
  }
}

beforeEach(() => {
  sb = sandbox("eris-bus-register-");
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

describe("eris bus register", () => {
  // admits: boundary-io: a skill registers agent:tpm from the runtime's env, never a flag it would have to know; the session id and runtime each env names must reach the hub's attach, for Claude Code and OpenCode alike
  it.each([
    ["a Claude Code env", { CLAUDE_CODE_SESSION_ID: CC }, CC, "claude-code"],
    ["an OpenCode env", { OPENCODE_SESSION_ID: "ses_tpm_oc" }, "ses_tpm_oc", "opencode"],
    ["a Claude Code env holding another session's OpenCode id", { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: CC, OPENCODE: "1", OPENCODE_SESSION_ID: "ses_other" }, CC, "claude-code"],
    ["an OpenCode env holding the id of the Claude Code session that started it", { OPENCODE: "1", OPENCODE_SESSION_ID: "ses_tpm_oc", CLAUDE_CODE_SESSION_ID: CC }, "ses_tpm_oc", "opencode"],
  ] as ReadonlyArray<readonly [string, Record<string, string>, string, string]>)("binds the env session with agent:tpm from %s", async (_label, env, session, runtime) => {
    await startDaemon();
    const r = await register(["--agent", "tpm", "--lane", "ops"], env);
    expect([r.status, r.stdout]).toEqual([0, `${session}\n`]);
    await hub.until(() => attachesOf(session).length > 0, "the attach");
    expect(attachesOf(session).at(-1)).toEqual({ t: "session_attach", session, runtime, agent: "tpm", lane: "ops" });
  });

  // admits: boundary-io: with no session in the env or flags there is nothing to register; a guess would tag another session as the TPM
  it("refuses with exit 2 when no session can be resolved", async () => {
    const r = await register(["--agent", "tpm"], {});
    expect([r.status, slugOf(r), r.stdout]).toEqual([2, "bus-usage", ""]);
    expect(r.stderr).toContain("OPENCODE_SESSION_ID");
    expect(attachesOf(CC)).toEqual([]);
  });
});
