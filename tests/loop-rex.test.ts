/**
 * Rex multiplexer support for `eris loop` (plugins/loop/rex.ts, launch.ts, open.ts, status.ts,
 * resume.ts, stop.ts, reap.ts, docs/LOOP.md#rex):
 *  - multiplexer resolution (`--multiplexer auto|rex|legacy`, `--rex-session`);
 *  - Rex 1.0 `session.create` / `session.new_window` with `idempotency_key`, `shell: "none"`,
 *    `login: false`, `exit.on_completion: false`, `focus: false`;
 *  - owner-only env file sourced and removed before exec, never placed in argv or Rex options;
 *  - immutable coordinate persistence in both `~/.eris/loop/rex/sessions/<id>.json` and the claim
 *    ledger (`~/.eris/loop/claims/<ISSUE>.json`);
 *  - supplied runtime `LoopRuntime.attach` seam (deduplicated across all verbs);
 *  - `open` / `attach`, `status`, `resume` (live `send` + `send-key enter` and exited recreate), `stop`
 *    (`send-key ctrl+c` + `block close`), `reap` (sessions, claims, worktrees) and revert safety.
 *
 * The seam is the loop handler over the loopback gateway, sandbox HOME, fake `claude` and stateful
 * fake `rex` of tests/helpers/loop-fixture.ts.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { decodeResult } from "eris/gates-contract";
import { LOOP_DEFAULTS } from "../plugins/index";
import type { LoopDefaults } from "../plugins/loop";
import { claimPath, readClaim } from "../plugins/loop/claims";
import { loopOf } from "../plugins/loop/names";
import { listRexRecords, rexDir, versionOk } from "../plugins/loop/rex";
import type { LoopRuntime, LoopRuntimeSession } from "../plugins/loop/runtime";
import { ageWorktree, loop, loopWorld, type LoopWorld, slugOf, stopServer, wakeHookOf } from "./helpers/loop-fixture";

setDefaultTimeout(60_000);

let w: LoopWorld;
beforeEach(async () => {
  w = await loopWorld();
  w.issues.set("ABC-7", { state: { name: "Todo", type: "unstarted" } });
  w.issues.set("ABC-8", { state: { name: "Todo", type: "unstarted" } });
});
afterEach(() => w.close());
afterAll(() => stopServer());

const launch = (extra: string[] = [], o: Parameters<typeof loop>[2] = {}) =>
  loop(w, ["launch", "one-shot", "ABC-7", "--cwd", w.repo, "--model", "sonnet", ...extra], o);

function fakeAttachableRuntime(
  withAttach = true,
  opts: { defaultHeadless?: boolean; withOverview?: boolean } = {},
): { rt: LoopRuntime; sessions: Map<string, LoopRuntimeSession>; attached: string[][]; stopped: string[] } {
  const sessions = new Map<string, LoopRuntimeSession>();
  const attached: string[][] = [];
  const stopped: string[] = [];
  let n = 0;
  const rt: LoopRuntime = {
    ...(opts.defaultHeadless === true ? { defaultHeadless: true } : {}),
    prepare: async (_env, input) => ({ model: input.model ?? "fast" }),
    spawn: async (_env, input) => {
      const id = `rt-sess-${++n}`;
      sessions.set(id, { id, name: input.name, state: "working", cwd: input.cwd, updatedAt: n });
      return id;
    },
    live: async (_env, issue, slug) =>
      [...sessions.values()]
        .filter((s) => s.state === "working" && loopOf(s.name, [])?.issue === issue && (slug === undefined || loopOf(s.name, [])?.slug === slug))
        .map((s) => `${s.id} · ${s.name} · ${s.state}`),
    find: async (_env, ref) =>
      [...sessions.values()].filter((s) => s.id === ref || s.name.toLowerCase() === ref.toLowerCase() || loopOf(s.name, [])?.issue === ref.toUpperCase()),
    stop: async (_env, s) => {
      stopped.push(s.id);
      sessions.set(s.id, { ...s, state: "stopped" });
    },
    resume: async (_env, s) => {
      sessions.set(s.id, { ...s, state: "working", updatedAt: ++n });
      return s.id;
    },
    failed: async () => [...sessions.values()].filter((s) => s.state === "failed"),
    status: async (_env, s, lines) => `${s.id} · ${s.name} · ${s.state}${lines.claim !== null ? `\nclaim: ${lines.claim}` : ""}`,
    working: (s) => s.state === "working",
    ...(opts.withOverview === true ? { overview: async () => [...sessions.values()].filter((s) => s.state === "working") } : {}),
    ...(withAttach
      ? {
          attach: (_env, s) => {
            const argv = ["fake-tui", "--session", s.id];
            attached.push(argv);
            return argv;
          },
        }
      : {}),
  };
  return { rt, sessions, attached, stopped };
}

describe("Rex multiplexer resolution and launch", () => {
  // admits: integration: when auto launch ignores a healthy Rex >= 1.0 server, drops idempotency_key/login=false/keep-open, or fails to persist immutable coordinates in both index and claim ledger, later verbs cannot address the block by UUID or keep receipt parity; observed across the fake rex control API, index files, claim ledger and stdout receipt.
  it("defaults to Rex >= 1.0 under auto, persists immutable coordinates, reuses --rex-session with focus=false, and keeps receipt parity", async () => {
    /** When auto skips Rex >= 1.0 or omits immutable coordinates/options, operators cannot open the loop in Rex or recover after a restart: observed on the receipt, JSON payload, session.create/new_window bodies, index file and claim ledger. */
    const rex = w.installRex({ version: "1.0.2-preview.2" });
    const r1 = await launch([], { format: "json" });
    expect([r1.rc, r1.stderr]).toEqual([0, ""]);
    const out1 = JSON.parse(r1.stdout) as { issue: string; slug: string; session: string; runtime: string; model: string; claimId: string; rex: { server: string; session_id: string; window_id: string; block_id: string } };
    expect(out1.issue).toBe("ABC-7");
    expect(out1.runtime).toBe("claude");
    expect(out1.rex).toEqual({
      server: rex.endpoint,
      session_id: "session:00000000-0000-0000-0000-000000000001",
      window_id: "window:00000000-0000-0000-0000-000000000002",
      block_id: "block:00000000-0000-0000-0000-000000000003",
    });
    // Legacy `claude --bg` was never invoked.
    expect(w.calls()).toEqual([]);

    // Claim ledger and Rex index both hold immutable coordinates and owner-only permissions.
    const claim = readClaim(w.home, "ABC-7")!;
    expect(claim).toMatchObject({ session_id: out1.session, multiplexer: "rex", rex: out1.rex });
    const records = listRexRecords(w.home);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ id: out1.session, name: "eris-loop-one-shot-abc-7", runtime: "claude", cwd: w.repo, model: "sonnet", rex: out1.rex, rex_session: "eris-loops" });
    expect(statSync(join(rexDir(w.home), "sessions")).mode & 0o777).toBe(0o700);

    // Inspect the exact `session.create` control API payload.
    const createCall = rex.calls().find((c) => c.args.includes("session.create"))!;
    expect(createCall.args).toContain("--autostart=false");
    const createBody = JSON.parse(createCall.stdin) as { label: string; idempotency_key: string; initial_windows: Array<{ window_label: string; layout: { block: { flavor: string; options: Record<string, unknown> } } }> };
    expect(createBody.label).toBe("eris-loops");
    expect(createBody.idempotency_key).toBe(`eris-loop:${out1.claimId}`);
    expect(createBody.initial_windows[0]!.window_label).toBe("one-shot-ABC-7");
    const opts = createBody.initial_windows[0]!.layout.block.options;
    expect(opts).toMatchObject({ shell: "none", login: false, cwd: w.repo, exit: { on_completion: false } });
    expect(opts).not.toHaveProperty("env");
    const cmd = opts.command as string[];
    expect(cmd.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
    expect(cmd).toContain("--session-id");
    expect(cmd).toContain(out1.session);
    expect(wakeHookOf(cmd)).toMatchObject({ asyncRewake: true });

    // Second launch reuses the existing `eris-loops` session via `session.new_window` with `focus: false`, keeping text receipt parity.
    const r2 = await loop(w, ["launch", "one-shot", "ABC-8", "--cwd", w.repo, "--model", "sonnet"]);
    expect(r2.rc).toBe(0);
    expect(r2.stderr).toBe("");
    const rec2 = listRexRecords(w.home).find((r) => r.name === "eris-loop-one-shot-abc-8")!;
    expect(r2.stdout).toBe(`delegated ABC-8 → loop one-shot · ${rec2.id} · model sonnet\n`);
    const newWinCall = rex.calls().find((c) => c.args.includes("session.new_window"))!;
    const newWinBody = JSON.parse(newWinCall.stdin) as { session_id: string; window_label: string; focus: boolean; idempotency_key: string };
    expect(newWinBody).toMatchObject({ session_id: out1.rex.session_id, window_label: "one-shot-ABC-8", focus: false });
    expect(newWinBody.idempotency_key.startsWith("eris-loop:")).toBe(true);

    // Live Rex session on ABC-7 blocks a second launch without --force; once exited it no longer blocks.
    const collide = await launch();
    expect([collide.rc, slugOf(collide.stderr)]).toEqual([2, "loop-usage"]);
    expect(collide.stderr).toContain(out1.session);
    rex.setBlock(out1.rex.block_id, { last_exit: { exit_code: 0 } });
    const afterExit = await loop(w, ["launch", "fixer", "ABC-7", "--cwd", w.repo, "--model", "sonnet", "--unclaimed"]);
    expect(afterExit.rc).toBe(0);
  });

  // admits: boundary-io: a Rex terminal does not inherit the launcher's env and its saved options.env is not for secrets; executing the real `/bin/sh -c WRAPPER` against fake claude proves the env file is 0600, delivers scrubbed+launchEnv vars, unsets server-inherited secrets, leaves REX_*/TERM intact, and removes itself before exec.
  it("passes child env through an owner-only file sourced and removed before exec, never via argv or Rex options", async () => {
    /** When the env file wrapper breaks, forgets to unset server-inherited markers, leaves the env file on disk, or shadows REX_* or TERM, a loop leaks secrets or loses its Rex context: observed on the real child env logged by fake claude and the empty env directory afterward. */
    const rex = w.installRex({
      runCommand: true,
      serverEnv: { CLAUDECODE: "leaked-from-rex-server", ERIS_YAKS_TOKEN: "leaked-token", HOUSE_SECRET: "leaked-house" },
    });
    const defaults: LoopDefaults = {
      ...LOOP_DEFAULTS,
      scrubEnv: ["HOUSE_SECRET", "HOUSE_PREFIX_*"],
      launchEnv: async () => ({ ok: true, value: { ERIS_CALLER_SESSION: "tpm-rex", MINTED_TOKEN: "secret'with\"quotes" } }),
    };
    const r = await launch([], {
      defaults,
      env: {
        CLAUDECODE: "1",
        CLAUDE_CODE_ENTRYPOINT: "cli",
        HOUSE_SECRET: "from-caller",
        HOUSE_PREFIX_X: "drop-me",
        REX_SESSION: "caller-rex-session-must-not-shadow",
        TERM: "caller-term-must-not-shadow",
        FAKE_CLAUDE_ENV_KEYS: "ERIS_CALLER_SESSION,MINTED_TOKEN,HOUSE_SECRET,HOUSE_PREFIX_X,REX_SESSION,TERM",
      },
    });
    expect([r.rc, r.stderr]).toEqual([0, ""]);
    // The real `/bin/sh` wrapper executed fake `claude` with the exact env contract.
    expect(w.calls()).toHaveLength(1);
    expect(w.calls()[0]!.slice(0, 6)).toEqual(["--session-id", expect.any(String), "--name", "eris-loop-one-shot-abc-7", "--model", "sonnet"]);
    expect(w.childEnvs()[0]).toEqual({
      cwd: w.repo,
      CLAUDECODE: null,
      CLAUDE_CODE_ENTRYPOINT: null,
      ERIS_YAKS_TOKEN: null,
      ERIS_CALLER_SESSION: "tpm-rex",
      MINTED_TOKEN: "secret'with\"quotes",
      HOUSE_SECRET: null,
      HOUSE_PREFIX_X: null,
      REX_SESSION: "session:00000000-0000-0000-0000-000000000001",
      TERM: "xterm-256color",
    });
    // The env file was deleted by the wrapper before exec, and no secret appeared in rex's stdin or argv.
    expect(readdirSync(join(rexDir(w.home), "env"))).toEqual([]);
    const rexCallText = JSON.stringify(rex.calls());
    expect(rexCallText).not.toContain("secret'with");
    expect(rexCallText).not.toContain("tpm-rex");
  });

  // admits: integration: a loop inside the shared container can rename it, so a launch that finds it by label alone creates a duplicate session; observed on the second launch's coordinates, the fake rex session list and the replacement after the container is gone.
  it("reuses the remembered container session after a rename, and replaces it once it is gone", async () => {
    /** When the container is looked up by label only, every rename fragments loops into another session: observed on rex.state().sessions. */
    const rex = w.installRex();
    const statePath = join(w.dir, "rex-state.json");
    const edit = (sessions: Array<{ session_id: string; label: string }>) => writeFileSync(statePath, JSON.stringify({ ...rex.state(), sessions }));
    const go = async (extra: string[] = []) => (JSON.parse((await launch(extra, { format: "json" })).stdout) as { rex: { session_id: string } }).rex.session_id;

    const first = await go();
    edit([{ session_id: first, label: "renamed-by-a-loop" }]);
    expect(await go(["--force"])).toBe(first);
    expect(rex.state().sessions).toHaveLength(1);

    edit([]);
    const replacement = await go(["--force"]);
    expect(replacement).not.toBe(first);
    expect(rex.state().sessions).toEqual([{ session_id: replacement, label: "eris-loops" }]);
  });

  // admits: boundary-io: exercises real `/bin/sh -c WRAPPER` env-file delivery, Rex launch prompt composition, and legacy headless scrubbing across process boundaries; no type or lint enforces runtime env or prompt text.
  it("tells Rex-hosted loops to rename only their window and exports ERIS_LOOP_REX_SESSION, while legacy launches omit both and scrub inherited ERIS_LOOP_REX_SESSION", async () => {
    /** When a Rex launch omits the Rex: shared-session header or ERIS_LOOP_REX_SESSION, loops overwrite the shared session's label; when a legacy child inherits ERIS_LOOP_REX_SESSION, hooks misclassify a non-Rex session as shared: observed on the prompt argv, child env, and legacy --settings env. */
    w.installRex({ runCommand: true });
    const rRex = await launch(["--rex-session", "team-loops"], {
      env: { FAKE_CLAUDE_ENV_KEYS: "ERIS_LOOP_REX_SESSION" },
    });
    expect([rRex.rc, rRex.stderr]).toEqual([0, ""]);
    const rexPrompt = w.calls()[0]!.at(-1)!;
    expect(rexPrompt).toContain("\nRex: ");
    expect(rexPrompt).toContain("`one-shot-ABC-7`");
    expect(rexPrompt).toContain("`team-loops`");
    expect(rexPrompt).toContain("`rex session rename`");
    expect(rexPrompt).toContain("`rex window rename <label>`");
    expect(w.childEnvs()[0]).toMatchObject({ ERIS_LOOP_REX_SESSION: "team-loops" });

    // A legacy launch spawned from inside a Rex loop scrubs ERIS_LOOP_REX_SESSION and omits the Rex: header.
    const rLegacy = await loop(w, ["launch", "one-shot", "ABC-8", "--cwd", w.repo, "--model", "sonnet", "--multiplexer", "legacy"], {
      env: { ERIS_LOOP_REX_SESSION: "team-loops", FAKE_CLAUDE_ENV_KEYS: "ERIS_LOOP_REX_SESSION" },
    });
    expect([rLegacy.rc, rLegacy.stderr]).toEqual([0, ""]);
    const legacyCall = w.calls()[1]!;
    const legacyPrompt = legacyCall[1]!;
    expect(legacyPrompt).not.toContain("\nRex: ");
    expect(w.childEnvs()[1]).toMatchObject({ ERIS_LOOP_REX_SESSION: null });
    const settingsIdx = legacyCall.indexOf("--settings");
    expect(settingsIdx).toBeGreaterThan(-1);
    const settings = JSON.parse(legacyCall[settingsIdx + 1]!) as { env: Record<string, string> };
    expect(settings.env.ERIS_LOOP_REX_SESSION).toBe("");
  });

  // admits: boundary-io: multiplexer probe interacts with PATH, semver ordering and live subprocess exit codes; auto must fall back silently when absent, warn once when < 1.0 or stopped, read `rex version` when whoami omits rex_version, and `--multiplexer rex` must fail closed before claiming.
  it("handles auto fallback (absent, < 1.0, stopped), version fallback, --multiplexer legacy, and fail-closed --multiplexer rex before claiming", async () => {
    /** When auto fails instead of falling back, or --multiplexer rex claims the issue before refusing, operators without Rex are broken and explicit Rex failures orphan claims: observed on exit codes, stderr warnings, gateway request logs and legacy spawns. */
    expect(versionOk("1.0.0")).toBe(true);
    expect(versionOk("1.0.2-preview.2")).toBe(true);
    expect(versionOk("1.0.0-rc.1")).toBe(false);
    expect(versionOk("0.1.0-preview.22")).toBe(false);

    // 1. Rex absent: auto falls back silently; --multiplexer rex fails closed BEFORE claiming.
    const refuseAbsent = await launch(["--multiplexer", "rex"]);
    expect([refuseAbsent.rc, slugOf(refuseAbsent.stderr), w.seen]).toEqual([1, "loop-launch-failed", []]);
    const autoAbsent = await launch();
    expect([autoAbsent.rc, autoAbsent.stderr, autoAbsent.stdout]).toEqual([0, "", "delegated ABC-7 → loop one-shot · job00001 · model sonnet\n"]);
    w.claims.clear();
    w.seen.length = 0;

    // 2. Rex < 1.0: auto warns once and falls back; --multiplexer rex fails closed before claiming.
    const rex = w.installRex({ version: "0.1.0-preview.22" });
    const refuseOld = await launch(["--multiplexer", "rex", "--force"]);
    expect([refuseOld.rc, slugOf(refuseOld.stderr), w.seen]).toEqual([1, "loop-launch-failed", []]);
    const autoOld = await launch(["--force"]);
    expect(autoOld.rc).toBe(0);
    expect(autoOld.stderr).toContain("WARN eris loop: Rex is not usable (the Rex server is 0.1.0-preview.22; loops need 1.0.0 or later); launching headless\n");
    expect(autoOld.stdout).toContain("job00002");

    // 3. Server stopped (whoami rc 4): auto warns once and falls back; --multiplexer rex fails closed.
    rex.setConfig({ whoamiRc: 4 });
    w.seen.length = 0;
    const refuseDown = await launch(["--multiplexer", "rex", "--force"]);
    expect([refuseDown.rc, slugOf(refuseDown.stderr), w.seen]).toEqual([1, "loop-launch-failed", []]);
    const autoDown = await launch(["--force"]);
    expect(autoDown.rc).toBe(0);
    expect(autoDown.stderr).toContain("WARN eris loop: Rex is not usable (rex whoami failed (rc=4)");

    // 4. whoami omits rex_version -> falls back to `rex version` CLI line; --multiplexer legacy skips Rex even when healthy.
    rex.setConfig({ whoamiRc: 0, version: "", cliVersion: "rex 1.0.2-preview.2" });
    const viaCliVer = await launch(["--force", "--rex-session", "custom-loops"]);
    expect([viaCliVer.rc, viaCliVer.stderr]).toEqual([0, ""]);
    expect(rex.state().sessions.some((s) => s.label === "custom-loops")).toBe(true);

    const forcedLegacy = await loop(w, ["launch", "one-shot", "ABC-8", "--cwd", w.repo, "--model", "sonnet", "--multiplexer", "legacy"]);
    expect([forcedLegacy.rc, forcedLegacy.stderr]).toEqual([0, ""]);
    expect(forcedLegacy.stdout).toContain("job00004");

    // 5. Bad operand values refuse with loop-usage (exit 2) before claiming.
    w.seen.length = 0;
    const badMux = await launch(["--multiplexer", "tmux"]);
    const badSess = await launch(["--rex-session", "line1\nline2"]);
    expect([badMux.rc, slugOf(badMux.stderr), badSess.rc, slugOf(badSess.stderr), w.seen]).toEqual([2, "loop-usage", 2, "loop-usage", []]);
  });
});

describe("Rex lifecycle verbs: open/attach, status, resume, stop, reap", () => {
  // admits: integration: open/attach must focus the exact block on `-S <server>` AND run `rex do session.select session_id=… window_id=…` (never by mutable label), and refuse headless sessions; observed on fake rex's recorded focus/selected state and stdout/stderr.
  it("opens a Rex loop via `open` and `attach` alias, and refuses a legacy headless session", async () => {
    /** When open omits session.select or addresses by label, Rex.app never switches to the loop's tab; when it accepts a headless job, it fails cryptically: observed on rex.state().focused/selected and exit slugs. */
    const rex = w.installRex();
    const launched = JSON.parse((await launch([], { format: "json" })).stdout) as { session: string; rex: { session_id: string; window_id: string; block_id: string } };

    const opened = await loop(w, ["open", "ABC-7"]);
    expect(opened).toEqual({
      rc: 0,
      stdout: `opened ABC-7 → loop one-shot · ${launched.session} · ${launched.rex.block_id}\n`,
      stderr: "",
    });
    expect(rex.state().focused).toEqual([{ session_id: launched.rex.session_id, block_id: launched.rex.block_id }]);
    expect(rex.state().selected).toEqual([{ session_id: launched.rex.session_id, window_id: launched.rex.window_id }]);

    const attached = await loop(w, ["attach", launched.rex.block_id], { format: "json" });
    expect([attached.rc, JSON.parse(attached.stdout)]).toEqual([0, { session: launched.session, name: "eris-loop-one-shot-abc-7", rex: launched.rex }]);

    // Legacy headless session refuses with loop-usage (exit 2).
    expect((await loop(w, ["launch", "one-shot", "ABC-8", "--cwd", w.repo, "--model", "sonnet", "--multiplexer", "legacy"])).rc).toBe(0);
    const legacyOpen = await loop(w, ["open", "ABC-8"]);
    expect([legacyOpen.rc, slugOf(legacyOpen.stderr)]).toEqual([2, "loop-usage"]);

    // When Rex.app is disconnected (`do session.select` fails), open fails closed with loop-launch-failed.
    rex.setConfig({ doFail: true });
    const appDown = await loop(w, ["open", "ABC-7"]);
    expect([appDown.rc, slugOf(appDown.stderr)]).toEqual([1, "loop-launch-failed"]);
  });

  // admits: integration: status must report live program_status, exited exit_code, closed state and full immutable coordinates for Rex sessions alongside claim info, and resolve mixed Rex + legacy sessions cleanly; observed on status stdout.
  it("reports Rex block state (program_status, exited with code, closed) and full coordinates in status, alongside legacy sessions", async () => {
    /** When status skips Rex records or drops coordinates/exit code, operators cannot tell live from exited Rex loops: observed on status output across live, program_status, exited, closed and mixed sessions. */
    const rex = w.installRex();
    const launched = JSON.parse((await launch([], { format: "json" })).stdout) as { session: string; claimId: string; rex: { session_id: string; window_id: string; block_id: string } };

    rex.setBlock(launched.rex.block_id, { program: "working" });
    const live = await loop(w, ["status", "ABC-7"]);
    expect(live).toEqual({
      rc: 0,
      stdout: [
        `${launched.session} · eris-loop-one-shot-abc-7 · working`,
        "cockpit: rex",
        `claim: ${launched.claimId.slice(0, 8)} · ABC-7 · session ${launched.session} · since 2026-11-17T12:00:00+00:00`,
        `rex: ${launched.rex.session_id} · ${launched.rex.window_id} · ${launched.rex.block_id} · working`,
        "",
      ].join("\n"),
      stderr: "",
    });

    rex.setBlock(launched.rex.block_id, { last_exit: { exit_code: 2 } });
    const exited = await loop(w, ["status", launched.session]);
    expect(exited.stdout).toContain(`${launched.session} · eris-loop-one-shot-abc-7 · exited (code 2)\n`);
    expect(exited.stdout).toContain(`rex: ${launched.rex.session_id} · ${launched.rex.window_id} · ${launched.rex.block_id} · exited (code 2)\n`);

    rex.setBlock(launched.rex.block_id, { closed: true });
    const closed = await loop(w, ["status", launched.rex.block_id]);
    expect(closed.stdout).toContain("· closed\n");

    // Legacy headless session beside Rex still resolves cleanly.
    expect((await loop(w, ["launch", "one-shot", "ABC-8", "--cwd", w.repo, "--model", "sonnet", "--multiplexer", "legacy"])).rc).toBe(0);
    const legacyStatus = await loop(w, ["status", "ABC-8"]);
    expect([legacyStatus.rc, legacyStatus.stdout.split("\n")[0]]).toEqual([0, "job00001 · eris-loop-one-shot-abc-8 · working"]);
  });

  // admits: integration: resume on a live Rex block must send the continuation via `rex send` (no removed `--submit` flag) followed by `rex send-key enter` (not refuse as working), while resume on an exited Rex block must open a new window running `claude --resume <id>`, update index + ledger coordinates, and close the old exited block; observed on fake rex sent prompts, key events, call order, new window payload, index and ledger.
  it("resumes a live Rex session via `rex send` + `rex send-key enter`, recreates an exited Rex window with `claude --resume`, and includes failed Rex sessions in `--all`", async () => {
    /** When resume uses the removed `--submit` flag, forgets `send-key enter`, refuses live Rex blocks, or forgets to re-bind new Rex coordinates after recreate, operators cannot nudge live loops or resume crashed ones: observed on rex.calls(), rex.state(), index records, ledger and receipts. */
    const rex = w.installRex();
    const launched = JSON.parse((await launch([], { format: "json" })).stdout) as { session: string; claimId: string; rex: { session_id: string; window_id: string; block_id: string } };

    // Live block -> `rex send` on stdin with continuation + claim lines, then `rex send-key enter`.
    const liveResume = await loop(w, ["resume", "ABC-7", "--prompt", "Check the failing gate."]);
    expect(liveResume).toEqual({ rc: 0, stdout: `resumed ABC-7 → loop one-shot · ${launched.session}\n`, stderr: "" });
    const calls = rex.calls();
    const sendIdx = calls.findIndex((c) => c.args.includes("send"));
    expect(sendIdx).toBeGreaterThanOrEqual(0);
    const sendCall = calls[sendIdx]!;
    expect(sendCall.args).not.toContain("--submit");
    expect(sendCall.args).toEqual(["-S", expect.any(String), "--autostart=false", "send", "-s", launched.rex.session_id, "-b", launched.rex.block_id]);
    expect(sendCall.stdin).toContain("Check the failing gate.");
    expect(sendCall.stdin).toContain(`Claim: ${launched.claimId} `);
    const enterCall = calls[sendIdx + 1];
    expect(enterCall?.args).toEqual(["-S", expect.any(String), "--autostart=false", "send-key", "-s", launched.rex.session_id, "-b", launched.rex.block_id, "enter"]);
    expect(rex.state().blocks[launched.rex.block_id]!.sent).toHaveLength(1);
    expect(rex.state().blocks[launched.rex.block_id]!.keys).toEqual(["enter"]);

    // Exited (non-zero) block -> `resume --all` recreates the Rex window with `claude --resume <id>`, updates coordinates, closes old block.
    rex.setBlock(launched.rex.block_id, { last_exit: { exit_code: 1 } });
    const all = await loop(w, ["resume", "--all", "--prompt", "Try again."], { format: "json" });
    expect([all.rc, JSON.parse(all.stdout)]).toEqual([0, { lines: [`resumed ABC-7 → loop one-shot · ${launched.session}`] }]);
    const updatedRec = listRexRecords(w.home).find((r) => r.id === launched.session)!;
    expect(updatedRec.rex.block_id).not.toBe(launched.rex.block_id);
    expect(rex.state().blocks[launched.rex.block_id]!.closed).toBe(true);
    expect(readClaim(w.home, "ABC-7")).toMatchObject({ claim_id: launched.claimId, session_id: launched.session, multiplexer: "rex", rex: updatedRec.rex });
    const newBlockCmd = rex.state().blocks[updatedRec.rex.block_id]!.options.command as string[];
    expect(newBlockCmd).toContain("--resume");
    expect(wakeHookOf(newBlockCmd)).toMatchObject({ asyncRewake: true });
    expect(newBlockCmd).toContain(launched.session);
  });

  // admits: integration: stop must send ctrl+c then close the Rex block, drop the index record, release the claim and move an In Progress issue to Todo; observed on fake rex keys/closed state, index, gateway claim and issue state.
  it("stops a Rex session with ctrl+c and block close, drops its index record, releases its claim, and moves the issue to Todo", async () => {
    /** When stop skips ctrl+c or leaves the Rex block/index behind, stopped loops keep burning tokens and blocking relaunches: observed on fake rex keys/closed state, index, claims and issue status. */
    const rex = w.installRex();
    const launched = JSON.parse((await launch([], { format: "json" })).stdout) as { session: string; rex: { block_id: string } };
    expect(w.issues.get("ABC-7")!.state.name).toBe("In Progress");

    const stopped = await loop(w, ["stop", "ABC-7"]);
    expect(stopped).toEqual({ rc: 0, stdout: `stopped ABC-7 → loop one-shot · ${launched.session}\n`, stderr: "" });
    expect(rex.state().blocks[launched.rex.block_id]!.keys).toEqual(["ctrl+c"]);
    expect(rex.state().blocks[launched.rex.block_id]!.closed).toBe(true);
    expect(listRexRecords(w.home)).toEqual([]);
    expect(w.claims.has("ABC-7")).toBe(false);
    expect(readClaim(w.home, "ABC-7")).toBeNull();
    expect(w.issues.get("ABC-7")!.state).toEqual({ name: "Todo", type: "unstarted" });
  });

  // admits: integration: reap must close exited/closed Rex blocks and unclaimed done/idle Rex blocks, keep live working Rex blocks (and protect their worktrees), release claims for exited Rex Claude sessions while failing closed on unknown block state, and mutate nothing under --dry-run; observed across real git worktrees, fake rex blocks, index and gateway claims.
  it("reaps finished Rex sessions and claims, keeps working Rex sessions and worktrees, and respects --dry-run", async () => {
    /** When reap ignores Rex sessions or releases claims on live/unknown Rex blocks, dead windows accumulate or live loops lose their claims and worktrees: observed on rex blocks, index, claims, worktrees and reap summary. */
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
    };
    const bin = join(w.dir, "bin");
    writeFileSync(join(bin, "gh"), "#!/bin/sh\necho '[]'\n", { mode: 0o755 });
    writeFileSync(join(bin, "lsof"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    git(w.repo, "init", "-q");
    writeFileSync(join(w.repo, "a.txt"), "a\n");
    git(w.repo, "add", "a.txt");
    git(w.repo, "commit", "-qm", "init");
    const wtLive = join(w.dir, "wt-live");
    const wtDone = join(w.dir, "wt-done");
    git(w.repo, "worktree", "add", "-q", wtLive, "-b", "live-branch");
    git(w.repo, "worktree", "add", "-q", wtDone, "-b", "done-branch");
    ageWorktree(wtLive);
    ageWorktree(wtDone);

    const rex = w.installRex();
    const liveL = JSON.parse((await loop(w, ["launch", "one-shot", "ABC-7", "--cwd", wtLive, "--model", "sonnet"], { format: "json" })).stdout) as { session: string; rex: { block_id: string } };
    const exitedL = JSON.parse((await loop(w, ["launch", "one-shot", "ABC-8", "--cwd", wtDone, "--model", "sonnet"], { format: "json" })).stdout) as { session: string; rex: { block_id: string } };
    w.issues.set("ABC-9", { state: { name: "Todo", type: "unstarted" } });
    const doneUnclaimed = JSON.parse((await loop(w, ["launch", "fixer", "ABC-9", "--cwd", wtDone, "--model", "sonnet", "--unclaimed"], { format: "json" })).stdout) as { session: string; rex: { block_id: string } };

    rex.setBlock(liveL.rex.block_id, { program: "working" });
    rex.setBlock(exitedL.rex.block_id, { last_exit: { exit_code: 0 } });
    rex.setBlock(doneUnclaimed.rex.block_id, { program: "done" });

    // --dry-run changes nothing.
    const dry = await loop(w, ["reap", "--dry-run", "--repo", w.repo]);
    expect(dry.rc).toBe(0);
    expect(dry.stdout).toContain(`dry-run: stop Rex session ${exitedL.session}`);
    expect(dry.stdout).toContain(`dry-run: stop Rex session ${doneUnclaimed.session}`);
    expect(dry.stdout).toContain("dry-run: release claim ");
    expect(rex.state().blocks[exitedL.rex.block_id]!.closed).toBe(false);
    expect(w.claims.has("ABC-8")).toBe(true);
    expect(existsSync(wtDone)).toBe(true);

    // Unknown Rex state fails closed: releases no Rex claim and drops no Rex session.
    rex.setConfig({ blockCallFail: true });
    expect((await loop(w, ["reap", "--repo", w.repo])).rc).toBe(0);
    expect(w.claims.has("ABC-8")).toBe(true);
    expect(listRexRecords(w.home)).toHaveLength(3);
    rex.setConfig({ blockCallFail: false });

    // Real reap closes exited + unclaimed done, releases exited claim, keeps working Rex session and wtLive, removes wtDone.
    const real = await loop(w, ["reap", "--repo", w.repo]);
    expect(real.rc).toBe(0);
    expect(rex.state().blocks[liveL.rex.block_id]!.closed).toBe(false);
    expect(rex.state().blocks[exitedL.rex.block_id]!.closed).toBe(true);
    expect(rex.state().blocks[doneUnclaimed.rex.block_id]!.closed).toBe(true);
    expect(listRexRecords(w.home).map((r) => r.id)).toEqual([liveL.session]);
    expect(w.claims.has("ABC-7")).toBe(true);
    expect(w.claims.has("ABC-8")).toBe(false);
    expect(existsSync(wtLive)).toBe(true);
    expect(existsSync(wtDone)).toBe(false);
    expect(real.stdout.trimEnd().split("\n").at(-1)).toBe(
      "reap: sessions stopped=2 failed=0 kept_working=1 · worktrees removed=1 failed=0 pruned_missing=0 kept_dirty=0 kept_open_pr=0 kept_busy=0 kept_working_loop=1 kept_unmerged=0 · claims released=1 failed=0",
    );
  });
});

describe("Supplied runtime with LoopRuntime.attach and revert compatibility", () => {
  // admits: integration: a supplied runtime offering `attach` must open in Rex, deduplicate with its runtime session across status/open/stop (never triggering loop-session-ambiguous), and a runtime without `attach` must refuse `--multiplexer rex` before claiming while staying headless under `auto`; observed on fake runtime + fake rex across all verbs.
  it("opens an attachable supplied runtime in Rex without double-matching in status/open/stop, and handles non-attachable runtimes", async () => {
    /** When matchSessions emits both runtime and rex entries for one attached runtime session, status/open/stop fail loop-session-ambiguous; when a non-attachable runtime is accepted under --multiplexer rex, it silently launches headless: observed on all verbs. */
    const rex = w.installRex();
    const { rt, sessions, attached } = fakeAttachableRuntime(true);
    const defaults: LoopDefaults = { ...LOOP_DEFAULTS, runtimes: { second: rt } };

    const launched = await loop(w, ["launch", "one-shot", "ABC-7", "--cwd", w.repo, "--runtime", "second"], { defaults, format: "json" });
    expect([launched.rc, launched.stderr]).toEqual([0, ""]);
    const out = JSON.parse(launched.stdout) as { session: string; rex: { session_id: string; window_id: string; block_id: string } };
    expect(out.session).toBe("rt-sess-1");
    expect(attached).toEqual([["fake-tui", "--session", "rt-sess-1"]]);
    expect(readClaim(w.home, "ABC-7")).toMatchObject({ runtime: "second", session_id: "rt-sess-1", multiplexer: "rex", rex: out.rex });

    // Status resolves ONCE (no `also:` self-duplicate) and appends `rex:`.
    const st = await loop(w, ["status", "ABC-7"], { defaults });
    expect(st.rc).toBe(0);
    expect(st.stdout).toContain("rt-sess-1 · eris-loop-one-shot-abc-7 · working\n");
    expect(st.stdout).toContain(`rex: ${out.rex.session_id} · ${out.rex.window_id} · ${out.rex.block_id} · running\n`);
    expect(st.stdout).not.toContain("also:");

    // Open works by issue key AND by Rex block_id without ambiguity.
    expect((await loop(w, ["open", "ABC-7"], { defaults })).rc).toBe(0);
    expect((await loop(w, ["open", out.rex.block_id], { defaults })).rc).toBe(0);

    // If the attached Rex window exits and the runtime session is resumed, a fresh Rex window re-attaches and updates the index + claim.
    rex.setBlock(out.rex.block_id, { last_exit: { exit_code: 0 } });
    sessions.set("rt-sess-1", { ...sessions.get("rt-sess-1")!, state: "idle" });
    const resumed = await loop(w, ["resume", "ABC-7", "--prompt", "Continue."], { defaults });
    expect(resumed).toEqual({ rc: 0, stdout: "resumed ABC-7 → loop one-shot · rt-sess-1\n", stderr: "" });
    const reattached = listRexRecords(w.home).find((r) => r.id === "rt-sess-1")!;
    expect(reattached.rex.block_id).not.toBe(out.rex.block_id);
    expect(readClaim(w.home, "ABC-7")).toMatchObject({ runtime: "second", session_id: "rt-sess-1", multiplexer: "rex", rex: reattached.rex });

    // Stop stops both the runtime and the attached Rex block and drops the Rex record.
    const stopped = await loop(w, ["stop", "ABC-7"], { defaults });
    expect(stopped).toEqual({ rc: 0, stdout: "stopped ABC-7 → loop one-shot · rt-sess-1\n", stderr: "" });
    expect(rex.state().blocks[reattached.rex.block_id]!.closed).toBe(true);
    expect(listRexRecords(w.home)).toEqual([]);

    // Runtime without `attach`: `--multiplexer rex` fails closed before claim; `auto` runs headless.
    const { rt: headlessRt } = fakeAttachableRuntime(false);
    const headlessDefaults: LoopDefaults = { ...LOOP_DEFAULTS, runtimes: { cloud: headlessRt } };
    w.seen.length = 0;
    const refused = await loop(w, ["launch", "one-shot", "ABC-8", "--cwd", w.repo, "--runtime", "cloud", "--multiplexer", "rex"], { defaults: headlessDefaults });
    expect([refused.rc, slugOf(refused.stderr), w.seen]).toEqual([1, "loop-launch-failed", []]);
    const autoHeadless = await loop(w, ["launch", "one-shot", "ABC-8", "--cwd", w.repo, "--runtime", "cloud"], { defaults: headlessDefaults, format: "json" });
    expect([autoHeadless.rc, autoHeadless.stderr]).toEqual([0, ""]);
    expect(JSON.parse(autoHeadless.stdout).rex).toBeUndefined();
  });

  // admits: integration: exercises defaultHeadless auto launch (zero Rex probe/window), explicit --multiplexer rex, bare status overview deduplication, on-demand open/attach (initial attach, live reuse, re-attach after close-ui), headless resume after exited/closed pane, and close-ui (bulk, <ref>, --dry-run, PTY claude skip/refusal, unrelated session preservation, claim rex clearing, and failed-close exit 1); observed across fake runtime, fake rex, Rex index and claim ledger.
  it("defaults defaultHeadless runtimes to headless under auto, attaches on demand via open, stays headless on resume, and closes detachable panes via close-ui without stopping sessions or touching PTY/TPM panes", async () => {
    /** When a server-backed runtime auto-opens Rex TUI panes, idle TUIs burn CPU; when open refuses headless attachable runtimes or close-ui kills server sessions, Claude PTY panes or TPM panes, operators lose work: observed across launch, status, open, resume and close-ui. */
    const rex = w.installRex({ version: "1.0.2-preview.2" });
    // Seed an unrelated non-loop session in Rex (simulating a TPM/operator console pane).
    const statePath = join(w.dir, "rex-state.json");
    const seeded = rex.state();
    seeded.sessions.push({ session_id: "session:tpm-console", label: "tpm/project" });
    seeded.blocks["block:tpm-pane"] = {
      session_id: "session:tpm-console",
      window_id: "window:tpm-main",
      window_label: "console",
      block_id: "block:tpm-pane",
      options: {},
      last_exit: null,
      program: "working",
      closed: false,
      sent: [],
      keys: [],
    };
    writeFileSync(statePath, JSON.stringify(seeded));

    const { rt, sessions, attached, stopped } = fakeAttachableRuntime(true, { defaultHeadless: true, withOverview: true });
    const defaults: LoopDefaults = { ...LOOP_DEFAULTS, runtimes: { daemon: rt } };

    // 1. Empty index bulk close-ui spawns no rex call.
    const emptyClose = await loop(w, ["close-ui"], { defaults });
    expect(emptyClose).toEqual({ rc: 0, stdout: "close-ui: closed=0 skipped_pty=0 failed=0\n", stderr: "" });
    expect(rex.calls()).toEqual([]);

    // 2. Under --multiplexer auto, defaultHeadless runtime launches headlessly with zero Rex calls.
    const launched = await loop(w, ["launch", "one-shot", "ABC-7", "--cwd", w.repo, "--runtime", "daemon"], { defaults, format: "json" });
    expect([launched.rc, launched.stderr]).toEqual([0, ""]);
    const out = JSON.parse(launched.stdout) as { session: string; rex?: unknown };
    expect([out.session, out.rex]).toEqual(["rt-sess-1", undefined]);
    expect(attached).toEqual([]);
    expect(rex.calls()).toEqual([]);
    expect(listRexRecords(w.home)).toEqual([]);
    expect(readClaim(w.home, "ABC-7")?.rex).toBeUndefined();

    // Bare `status` surfaces the headless daemon loop via `overview()`.
    const overviewHeadless = await loop(w, ["status"], { defaults });
    expect(overviewHeadless).toEqual({ rc: 0, stdout: "rt-sess-1 · eris-loop-one-shot-abc-7 · working · cockpit: headless\n", stderr: "" });

    // `close-ui <ref>` on an already-headless detachable loop is an idempotent no-op.
    const already = await loop(w, ["close-ui", "ABC-7"], { defaults });
    expect(already).toEqual({ rc: 0, stdout: "already headless ABC-7 → loop one-shot · rt-sess-1\n", stderr: "" });

    // 3. `open <ref>` attaches a Rex window on demand, persists index coordinates, focuses + selects, and deduplicates in bare `status`.
    const opened1 = await loop(w, ["open", "ABC-7"], { defaults, format: "json" });
    expect([opened1.rc, opened1.stderr]).toEqual([0, ""]);
    const openOut1 = JSON.parse(opened1.stdout) as { session: string; name: string; rex: { session_id: string; window_id: string; block_id: string } };
    expect([openOut1.session, openOut1.name]).toEqual(["rt-sess-1", "eris-loop-one-shot-abc-7"]);
    expect(attached).toEqual([["fake-tui", "--session", "rt-sess-1"]]);
    expect(rex.state().selected).toEqual([{ session_id: openOut1.rex.session_id, window_id: openOut1.rex.window_id }]);
    expect(listRexRecords(w.home).map((r) => r.id)).toEqual(["rt-sess-1"]);
    const overviewRex = await loop(w, ["status"], { defaults });
    expect(overviewRex.stdout).toBe("rt-sess-1 · eris-loop-one-shot-abc-7 · running · cockpit: rex\n");

    // Calling `open` again while the Rex block is live reuses and focuses it without opening a duplicate.
    const opened2 = await loop(w, ["attach", "ABC-7"], { defaults, format: "json" });
    expect([opened2.rc, JSON.parse(opened2.stdout)]).toEqual([0, openOut1]);
    expect(attached).toHaveLength(1);

    // 4. Launch a Claude loop (PTY-hosted in Rex) AND an explicit `--multiplexer rex` daemon loop on ABC-9.
    w.issues.set("ABC-9", { state: { name: "Todo", type: "unstarted" } });
    const claudeLaunch = JSON.parse((await loop(w, ["launch", "one-shot", "ABC-8", "--cwd", w.repo, "--model", "sonnet"], { defaults, format: "json" })).stdout) as {
      session: string;
      rex: { block_id: string };
    };
    const explicitRex = JSON.parse(
      (await loop(w, ["launch", "one-shot", "ABC-9", "--cwd", w.repo, "--runtime", "daemon", "--multiplexer", "rex"], { defaults, format: "json" })).stdout,
    ) as { session: string; rex: { server: string; session_id: string; window_id: string; block_id: string } };
    expect(readClaim(w.home, "ABC-9")?.rex).toEqual(explicitRex.rex);

    // `close-ui <claude-ref>` refuses with loop-usage (exit 2) and leaves the Claude block open.
    const refuseClaude = await loop(w, ["close-ui", "ABC-8"], { defaults });
    expect([refuseClaude.rc, slugOf(refuseClaude.stderr)]).toEqual([2, "loop-usage"]);
    expect(rex.state().blocks[claudeLaunch.rex.block_id]!.closed).toBe(false);

    // `close-ui --dry-run` prints detachable panes and mutates nothing.
    const dry = await loop(w, ["close-ui", "--dry-run"], { defaults });
    expect(dry.rc).toBe(0);
    expect(dry.stdout).toContain(`dry-run: close UI ABC-7 → loop one-shot · rt-sess-1 · ${openOut1.rex.block_id}\n`);
    expect(dry.stdout).toContain(`dry-run: close UI ABC-9 → loop one-shot · rt-sess-2 · ${explicitRex.rex.block_id}\n`);
    expect(dry.stdout).toContain("close-ui: closed=2 skipped_pty=1 failed=0\n");
    expect(rex.state().blocks[openOut1.rex.block_id]!.closed).toBe(false);
    expect(rex.state().blocks[explicitRex.rex.block_id]!.closed).toBe(false);

    // Real bulk `close-ui`: closes both daemon panes WITHOUT ctrl+c or rt.stop(), clears ABC-9 claim `rex`, skips Claude PTY pane, preserves TPM pane.
    const closed = await loop(w, ["close-ui"], { defaults, format: "json" });
    expect([closed.rc, closed.stderr]).toEqual([0, ""]);
    const closedLines = (JSON.parse(closed.stdout) as { lines: string[] }).lines;
    expect(closedLines.at(-1)).toBe("close-ui: closed=2 skipped_pty=1 failed=0");
    expect(rex.state().blocks[openOut1.rex.block_id]!.closed).toBe(true);
    expect(rex.state().blocks[openOut1.rex.block_id]!.keys).toEqual([]);
    expect(rex.state().blocks[explicitRex.rex.block_id]!.closed).toBe(true);
    expect(rex.state().blocks[explicitRex.rex.block_id]!.keys).toEqual([]);
    expect(rex.state().blocks[claudeLaunch.rex.block_id]!.closed).toBe(false);
    expect(rex.state().blocks["block:tpm-pane"]!.closed).toBe(false);
    expect(stopped).toEqual([]);
    expect(sessions.get("rt-sess-1")!.state).toBe("working");
    expect(sessions.get("rt-sess-2")!.state).toBe("working");
    expect(listRexRecords(w.home).map((r) => r.id)).toEqual([claudeLaunch.session]);
    expect(readClaim(w.home, "ABC-9")?.rex).toBeUndefined();
    expect(readClaim(w.home, "ABC-9")?.multiplexer).toBeUndefined();

    // 5. Re-attaching after `close-ui` opens a fresh Rex block; `resume` after an exited block stays headless instead of reopening a TUI pane.
    const reopened = JSON.parse((await loop(w, ["open", "ABC-7"], { defaults, format: "json" })).stdout) as { rex: { block_id: string } };
    expect(reopened.rex.block_id).not.toBe(openOut1.rex.block_id);
    rex.setBlock(reopened.rex.block_id, { last_exit: { exit_code: 0 } });
    sessions.set("rt-sess-1", { ...sessions.get("rt-sess-1")!, state: "idle" });
    const resumed = await loop(w, ["resume", "ABC-7", "--prompt", "Stay headless."], { defaults });
    expect(resumed).toEqual({ rc: 0, stdout: "resumed ABC-7 → loop one-shot · rt-sess-1\n", stderr: "" });
    expect(rex.state().blocks[reopened.rex.block_id]!.closed).toBe(true);
    expect(listRexRecords(w.home).some((r) => r.id === "rt-sess-1")).toBe(false);

    // 6. When `rex block close` fails, bulk `close-ui` keeps the index record for retry and exits 1 (loop-launch-failed).
    const attachedForFail = JSON.parse((await loop(w, ["open", "ABC-7"], { defaults, format: "json" })).stdout) as { rex: { block_id: string } };
    rex.setConfig({ blockCloseFail: true });
    const closeFail = await loop(w, ["close-ui"], { defaults });
    expect([closeFail.rc, slugOf(closeFail.stderr)]).toEqual([1, "loop-launch-failed"]);
    expect(closeFail.stdout).toContain("close-ui: closed=0 skipped_pty=1 failed=1\n");
    expect(listRexRecords(w.home).some((r) => r.id === "rt-sess-1" && r.rex.block_id === attachedForFail.rex.block_id)).toBe(true);
  });

  // admits: boundary-io: revert compatibility (U1) requires that claim ledger files written with `multiplexer` and `rex` still decode under the pre-Rex ClaimRecord schema on disk; observed by decoding the real written claim JSON through both schemas.
  it("writes claim ledger records with Rex fields that remain readable after a revert to the pre-Rex schema", async () => {
    /** When adding Rex coordinates breaks decoding under the pre-Rex ClaimRecord schema, reverting the PR orphans every in-flight claim on disk: observed by decoding the real written claim JSON with the legacy schema. */
    w.installRex();
    expect((await launch()).rc).toBe(0);
    const raw = JSON.parse(readFileSync(claimPath(w.home, "ABC-7"), "utf8")) as Record<string, unknown>;
    expect(raw.multiplexer).toBe("rex");
    expect(raw.rex).toBeDefined();

    const PreRexClaim = Schema.Struct({
      issue: Schema.String,
      claim_id: Schema.String,
      loop: Schema.String,
      runtime: Schema.String,
      session_id: Schema.NullOr(Schema.String),
      claimed_at: Schema.String,
    });
    const decoded = decodeResult(PreRexClaim, raw);
    expect(decoded._tag).toBe("Success");
    if (decoded._tag === "Success") {
      expect(decoded.success.issue).toBe("ABC-7");
      expect(decoded.success.session_id).toBe(raw.session_id as string);
    }
  });
});
