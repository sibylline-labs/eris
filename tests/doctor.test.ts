/**
 * `eris doctor` at the CLI seam: drives `main` (and the compiled binary via
 * `sandbox`) over synthetic Claude Code and Claude Desktop session transcripts,
 * settings, and `~/.eris/yaks.json` states.
 */

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, type Sandbox, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

let sb: Sandbox;
afterEach(() => sb?.cleanup());

interface TurnSpec {
  id: string;
  model: string;
  input?: number;
  cacheCreate?: number;
  cacheRead?: number;
  output?: number;
  speed?: string;
  chunks?: number;
  editFile?: string;
}

function makeJsonl(opts: {
  cwd: string;
  prompts: string[];
  turns: TurnSpec[];
  compactions?: number;
  remoteControl?: boolean;
  oversizedToolOutput?: boolean;
}): string {
  const lines: string[] = [];
  if (opts.remoteControl) {
    lines.push(JSON.stringify({ type: "bridge-session", cwd: opts.cwd }));
  }
  for (const p of opts.prompts) {
    lines.push(JSON.stringify({ type: "user", cwd: opts.cwd, message: { role: "user", content: p } }));
  }
  if (opts.oversizedToolOutput) {
    lines.push(
      JSON.stringify({
        type: "user",
        cwd: opts.cwd,
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_big", is_error: true, content: "x".repeat(13_000) }] },
      }),
    );
  }
  for (let i = 0; i < (opts.compactions ?? 0); i++) {
    lines.push(JSON.stringify({ type: "system", subtype: "compact_boundary", cwd: opts.cwd }));
  }
  let toolSeq = 0;
  for (const t of opts.turns) {
    const chunks = t.chunks ?? 1;
    const toolUseId = t.editFile ? `tu_${++toolSeq}` : undefined;
    for (let c = 0; c < chunks; c++) {
      const content =
        c === chunks - 1 && t.editFile
          ? [{ type: "tool_use", id: toolUseId, name: "Edit", input: { file_path: t.editFile } }]
          : [{ type: "text", text: "ok" }];
      lines.push(
        JSON.stringify({
          type: "assistant",
          cwd: opts.cwd,
          message: {
            id: t.id,
            model: t.model,
            content,
            usage: {
              input_tokens: t.input ?? 10,
              cache_creation_input_tokens: t.cacheCreate ?? 0,
              cache_read_input_tokens: t.cacheRead ?? 10_000,
              output_tokens: Math.max(1, Math.round(((t.output ?? 200) * (c + 1)) / chunks)),
              ...(t.speed ? { speed: t.speed } : {}),
            },
          },
        }),
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

describe("eris doctor --usage", () => {
  // admits: streaming JSONL emits multiple assistant rows per message.id; without deduplication every turn is overcounted 3-4x, and secret scrubbing in prompt excerpts is only observable in the rendered JSON.
  it("deduplicates streaming assistant rows, detects heavy-model/marathon/thrash leaks, and redacts secrets in excerpts", async () => {
    /** When streaming assistant chunks are not deduped by message.id or redaction is skipped, turn counts inflate and secrets leak into the doctor JSON: observed on `eris doctor --usage --output json`. */
    sb = sandbox("eris-doctor-usage-");
    const gameDir = join(sb.dir, "space-game");
    mkdirSync(gameDir, { recursive: true });
    // 900-line monolith with no git, linter, typecheck or verify script.
    writeFileSync(join(gameDir, "game.js"), Array.from({ length: 900 }, (_, i) => `const x${i} = ${i};`).join("\n"));
    const projDir = join(sb.home, ".claude", "projects", "-tmp-space-game");
    mkdirSync(projDir, { recursive: true });
    writeFileSync(
      join(sb.home, ".claude", "settings.json"),
      JSON.stringify({ model: "claude-fable-5-2", effortLevel: "max", alwaysThinkingEnabled: true }),
    );

    const fakeSecret = ["ghp", "_1234567890abcdef1234567890abcdef1234"].join("");
    const turns: TurnSpec[] = Array.from({ length: 12 }, (_, i) => ({
      id: `msg_${i}`,
      model: "claude-fable-5-2",
      chunks: 4,
      cacheCreate: i === 0 ? 45_000 : i % 3 === 0 ? 25_000 : 0,
      cacheRead: 110_000,
      output: 250,
      speed: "fast",
      editFile: i < 6 ? join(gameDir, "player.ts") : undefined,
    }));

    writeFileSync(
      join(projDir, "sess-1.jsonl"),
      makeJsonl({
        cwd: gameDir,
        prompts: [
          `fix the jump physics and use token ${fakeSecret}`,
          "still broken, try again",
          "still not working, you broke it",
          "undo that, still broken",
        ],
        turns,
        compactions: 3,
        remoteControl: true,
        oversizedToolOutput: true,
      }),
    );

    const res = await sb.run(["doctor", "--usage", "--output", "json"]);
    expect(res.status).toBe(1);
    const doc = JSON.parse(res.stdout) as {
      schema: string;
      version: number;
      checks: Array<{ id: string; status: string }>;
      usage: {
        sessions_scanned: number;
        total_turns: number;
        heavy_share_pct: number;
        fast_turns: number;
        marathon_sessions: number;
        thrash_sessions: number;
        remote_control_sessions: number;
        top_sessions: Array<{ sample_prompts: string[]; max_same_file_edits: number; thrashed_file: string }>;
        top_projects: Array<{
          name: string;
          has_claude_md: boolean;
          has_git: boolean;
          has_linter: boolean;
          has_typecheck: boolean;
          has_verify_script: boolean;
          largest_source_file: string | null;
          largest_source_lines: number;
        }>;
      };
    };

    expect(doc.schema).toBe("eris.doctor");
    expect(doc.version).toBe(1);
    expect(doc.usage.sessions_scanned).toBe(1);
    // 12 turns × 4 streamed chunks must collapse to exactly 12 unique turns.
    expect(doc.usage.total_turns).toBe(12);
    expect(doc.usage.heavy_share_pct).toBe(100);
    expect(doc.usage.fast_turns).toBe(12);
    expect(doc.usage.marathon_sessions).toBe(1);
    expect(doc.usage.thrash_sessions).toBe(1);
    expect(doc.usage.remote_control_sessions).toBe(1);
    expect(doc.usage.top_sessions[0]!.max_same_file_edits).toBe(6);
    expect(doc.usage.top_sessions[0]!.thrashed_file).toBe("player.ts");
    expect(doc.usage.top_projects[0]).toMatchObject({
      name: "space-game",
      has_claude_md: false,
      has_git: false,
      has_linter: false,
      has_typecheck: false,
      has_verify_script: false,
      largest_source_file: "game.js",
      largest_source_lines: 900,
    });
    expect(res.stdout).not.toContain(fakeSecret);

    const byId = new Map(doc.checks.map((c) => [c.id, c.status]));
    expect(byId.get("usage.model-overkill")).toBe("fail");
    expect(byId.get("usage.marathon-sessions")).toBe("fail");
    expect(byId.get("usage.thrash-loops")).toBe("fail");
    expect(byId.get("usage.project-scaffolding")).toBe("warn");
  });

  // admits: Claude Desktop local-agent-mode sessions live under Application Support/Claude, not ~/.claude/projects; only a real filesystem fixture verifies discovery and solo zero-login pass behavior.
  it("discovers Claude Desktop local-agent-mode sessions and passes cleanly with zero account or Linear", async () => {
    /** When Desktop local-agent-mode discovery is broken or solo mode nags about missing yaks.json, a non-Linear Claude Desktop user gets empty results or spurious failures: observed on `eris doctor --output json`. */
    sb = sandbox("eris-doctor-desktop-");
    const appDir = join(sb.dir, "my-app");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, "CLAUDE.md"), "# My App\nKeep changes small.\n");
    mkdirSync(join(sb.home, ".claude"), { recursive: true });
    writeFileSync(
      join(sb.home, ".claude", "settings.json"),
      JSON.stringify({
        model: "claude-sonnet-5-5",
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "python3 ~/.claude/hooks/eris-doctor-guard.py" }] }] },
      }),
    );

    const desktopProj = join(
      sb.home,
      "Library",
      "Application Support",
      "Claude",
      "local-agent-mode-sessions",
      "org-1",
      "acct-1",
      "local_abc",
      ".claude",
      "projects",
      "-tmp-my-app",
    );
    mkdirSync(desktopProj, { recursive: true });
    writeFileSync(
      join(desktopProj, "desktop-sess.jsonl"),
      makeJsonl({
        cwd: appDir,
        prompts: ["add a pause button to the title screen"],
        turns: [{ id: "m1", model: "claude-sonnet-5-5", cacheCreate: 8_000, cacheRead: 12_000, output: 300 }],
      }),
    );

    const res = await sb.run(["doctor", "--output", "json"]);
    expect({ status: res.status, stderr: res.stderr }).toEqual({ status: 0, stderr: "" });
    const doc = JSON.parse(res.stdout) as {
      orgs: unknown[];
      summary: { fail: number; warn: number };
      checks: Array<{ id: string; status: string }>;
      usage: { sessions_scanned: number; total_turns: number };
    };
    expect(doc.orgs).toEqual([]);
    expect(doc.usage.sessions_scanned).toBe(1);
    expect(doc.usage.total_turns).toBe(1);
    expect(doc.summary.fail).toBe(0);
    expect(doc.checks.find((c) => c.id === "install.token-file-mode")?.status).toBe("pass");
  });
});

describe("eris doctor flags and --fix", () => {
  // admits: `--fix` chmods `~/.eris/yaks.json` and re-runs checks; invalid `--days` and unknown `--org` have specific exit codes and slugs only observable at the CLI seam.
  it("repairs permissive ~/.eris/yaks.json with --fix and rejects bad --days / unknown --org", async () => {
    /** When --fix fails to tighten permissions or --days/--org return wrong slugs or exit codes, scripts and repairs break: observed on the sandboxed file mode and exit status. */
    sb = sandbox("eris-doctor-fix-");
    const erisDir = join(sb.home, ".eris");
    mkdirSync(erisDir, { recursive: true });
    const yaksFile = join(erisDir, "yaks.json");
    writeFileSync(yaksFile, JSON.stringify({ url: "https://api.example.com" }));
    chmodSync(yaksFile, 0o644);

    const fixed = await sb.run(["doctor", "--fix", "--output", "json"]);
    expect(fixed.status).toBe(0);
    expect(statSync(yaksFile).mode & 0o777).toBe(0o600);
    const fixedDoc = JSON.parse(fixed.stdout) as { fix: { applied: Array<{ id: string; before: string; after: string }> } };
    expect(fixedDoc.fix.applied[0]).toMatchObject({ id: "install.token-file-mode", before: "fail", after: "pass" });

    const badDays = await sb.run(["doctor", "--days", "0"]);
    expect(badDays.status).toBe(1);
    expect(badDays.stderr).toContain("slug: doctor-days-invalid");

    const badOrg = await sb.run(["doctor", "--org", "01ARZ3NDEKTSV4RRFFQ69G5FAV"]);
    expect(badOrg.status).toBe(3);
    expect(badOrg.stderr).toContain("slug: org-not-signed-in");
  });

  // admits: the eris-doctor skill's zero-install inline Python fallback runs on machines without eris or bun; no TypeScript compiler checks an embedded Python block inside markdown.
  it("skills/eris-doctor inline Python fallback parses transcripts cleanly and redacts secrets", () => {
    /** When a syntax error or schema mismatch sneaks into the inline python fallback in skills/eris-doctor/SKILL.md, non-technical users without bun hit a broken fallback: observed by running the extracted block against a sandboxed HOME. */
    sb = sandbox("eris-doctor-skill-py-");
    const skillMd = readFileSync(join(REPO, "skills", "eris-doctor", "SKILL.md"), "utf8");
    const match = /python3 - <<'PY'\n([\s\S]*?)\nPY/.exec(skillMd);
    expect(match).not.toBeNull();

    const gameDir = join(sb.dir, "vibe-game");
    mkdirSync(gameDir, { recursive: true });
    writeFileSync(join(gameDir, "main.ts"), Array.from({ length: 850 }, (_, i) => `export const v${i} = ${i};`).join("\n"));
    const projDir = join(sb.home, ".claude", "projects", "-tmp-vibe-game");
    mkdirSync(projDir, { recursive: true });
    const fakeSecret = ["sk", "-ant-secret1234567890abcdef"].join("");
    writeFileSync(
      join(projDir, "game.jsonl"),
      makeJsonl({
        cwd: gameDir,
        prompts: [`make the boss fight harder ${fakeSecret}`],
        turns: [{ id: "m1", model: "claude-fable-5-2", chunks: 3, cacheRead: 90_000, output: 200 }],
      }),
    );

    const run = Bun.spawnSync(["python3", "-"], {
      stdin: Buffer.from(match![1]!, "utf8"),
      env: { PATH: process.env.PATH ?? "", HOME: sb.home },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect({ code: run.exitCode, stderr: run.stderr.toString("utf8") }).toEqual({ code: 0, stderr: "" });
    const stdout = run.stdout.toString("utf8");
    expect(stdout).not.toContain(fakeSecret);
    const out = JSON.parse(stdout) as {
      usage: {
        sessions_scanned: number;
        total_turns: number;
        heavy_share_pct: number;
        top_projects: Array<{
          name: string;
          has_git: boolean;
          has_linter: boolean;
          largest_source_file: string | null;
          largest_source_lines: number;
        }>;
      };
    };
    expect(out.usage).toMatchObject({ sessions_scanned: 1, total_turns: 1, heavy_share_pct: 100 });
    expect(out.usage.top_projects[0]).toMatchObject({
      name: "vibe-game",
      has_git: false,
      has_linter: false,
      largest_source_file: "main.ts",
      largest_source_lines: 850,
    });

    // Disclosed engineering-harness reference exists and is linked from SKILL.md (relative + URL fallback).
    const harnessRef = readFileSync(join(REPO, "skills", "eris-doctor", "references", "agentic-harness.md"), "utf8");
    expect(harnessRef).toContain("control ladder");
    expect(skillMd).toContain("references/agentic-harness.md");
    expect(skillMd).toContain("https://raw.githubusercontent.com/sibylline-labs/eris/main/skills/eris-doctor/references/agentic-harness.md");
  });
});

describe("eris doctor bus.machine-id", () => {
  // admits: [boundary-io] the finding crosses a child eris, bus.sock and the status JSON; a renamed field or a lost org selector turns it into a silent pass that no type sees.
  it("fails with the re-key command while another machine uses this machine's bus id, and passes once it stops", async () => {
    /** When doctor misreads the daemon's status, two cloned machines keep dropping each other's events under a clean checkup: observed on the check's status and fix in `eris doctor --output json`. */
    sb = sandbox("eris-doctor-bus-");
    const org = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const erisDir = join(sb.home, ".eris");
    mkdirSync(erisDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(erisDir, "yaks.json"), JSON.stringify({ url: "http://127.0.0.1:9", token: ["sib", org, "x".repeat(43)].join("_") }), { mode: 0o600 });

    let contested = true;
    const daemon = Bun.listen({
      unix: join(erisDir, "bus.sock"),
      socket: {
        data(socket) {
          const status = { op: "status", pid: process.pid, version: "0.0.0", build: null, exe: "/eris", started_at: "2026-01-01T00:00:00.000Z", hub: "connecting", sessions: [] };
          socket.write(`${JSON.stringify({ ...status, ...(contested ? { hub_contested: { since: "2026-01-01T00:01:00.000Z" } } : {}) })}\n`);
        },
      },
    });
    const check = async () => {
      const res = await sb.run(["doctor", "--output", "json"]);
      return (JSON.parse(res.stdout) as { checks: Array<{ id: string; status: string; fix?: string }> }).checks.find((c) => c.id === "bus.machine-id");
    };
    try {
      expect(await check()).toMatchObject({ status: "fail", fix: "On the copy, run: eris bus run --new-machine-id --detach" });
      contested = false;
      expect(await check()).toMatchObject({ status: "pass", summary: `no other machine uses this machine's bus id in org ${org}` });
    } finally {
      daemon.stop(true);
    }
  });
});

describe("eris doctor loop.capacity", () => {
  // admits: [boundary-io] the finding crosses a child eris and its JSON or its failure block; a renamed field or slug turns a broken hosts.json into a silent pass.
  it("lists this machine's loops against its cap, and fails on a hosts.json nothing can read", async () => {
    /** When doctor misreads the capacity reply, a machine that refuses every placed loop looks healthy: observed on the check's status and evidence in `eris doctor --output json`. */
    sb = sandbox("eris-doctor-loops-");
    const erisDir = join(sb.home, ".eris");
    mkdirSync(erisDir, { recursive: true, mode: 0o700 });
    const check = async (hosts: string) => {
      writeFileSync(join(erisDir, "hosts.json"), hosts);
      const res = await sb.run(["doctor", "--output", "json"]);
      return (JSON.parse(res.stdout) as { checks: Array<{ id: string; status: string; evidence: string[] }> }).checks.find((c) => c.id === "loop.capacity")!;
    };
    const ok = await check('{"hosts":{"local":{"max_loops":4}}}');
    expect(ok.status).toBe("pass");
    expect(ok.evidence[0]).toStartWith("local: 0 of 4 loops");
    expect((await check("{")).status).toBe("fail");
  });
});
