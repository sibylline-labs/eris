/** The sandbox `eris yak issue|suggest` runs in: a HOME, a real git repo and a loopback gateway that records each POST body. */

import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface Case {
  name: string;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  stdin?: string;
  bench?: boolean;
}

export interface Fixture {
  cases: Case[];
  /** The POST bodies since the last call, oldest first. */
  bodies(): string[];
  stop(): Promise<void>;
}

const ORACLE_CACHE = resolve(import.meta.dir, "../../../data/scratch/oracle-cache");
const RECORDED_MAX = 64;
const REDACTED_MARK = "«redacted:";

/** Token shapes are put together here, so no literal reads as a credential. */
const TOKEN = ["sib", "01JZ8Q4T7V9XW2Y3Z4A5B6C7D8", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v"].join("_");
const GITHUB = "ghp" + "_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";

function keyOf(s: Record<string, string>): string {
  const canonical = JSON.stringify({ summary: s.summary, body: s.body, evidence: s.evidence });
  return createHash("sha256").update(`${s.device_id}\n${s.execution_id}\n${s.verb}\n${canonical}`).digest("hex");
}

/** `/s/<scenario>/v1/yaks`: the first segment pair picks the answer; none is the healthy gateway. */
function gateway(recorded: string[]) {
  const receipt = (body: string, over: Record<string, unknown> = {}) => {
    const key = keyOf(JSON.parse(body));
    return Response.json({ id: `obs_${key.slice(0, 26)}`, idempotency_key: key, replay: false, contract_version: "2.0.0", ...over });
  };
  const status = (configured: boolean) =>
    Response.json({ configured, observation_count: 41, last_filed_issue_identifier: "ENG-7", pending_count: 0, oldest_pending_received_at: null });
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = req.url.slice(req.url.indexOf("/", 8));
      const scenario = path.startsWith("/s/") ? path.slice(3, path.indexOf("/", 3)) : "";
      if (path.endsWith("/v1/yaks/status")) {
        if (scenario === "status-500") return new Response("boom", { status: 500 });
        if (scenario === "status-shape") return Response.json({ configured: false });
        return status(scenario !== "parked");
      }
      const body = await req.text();
      if (recorded.length < RECORDED_MAX) recorded.push(body);
      const code = /^status-code-(\d+)$/.exec(scenario);
      if (code) return Response.json({ type: "about:blank", status: Number(code[1]) }, { status: Number(code[1]) });
      if (scenario === "redirect") return new Response(null, { status: 302, headers: { location: "/elsewhere" } });
      if (scenario === "not-json") return new Response("<html>hello</html>");
      if (scenario === "wrong-shape") return Response.json({ id: "obs_1", replay: "no" });
      if (scenario === "large") return new Response(`{"id":"${"x".repeat(80_000)}"}`);
      if (scenario === "large-500") return new Response("x".repeat(80_000), { status: 500 });
      if (scenario === "replay") return receipt(body, { replay: true });
      if (scenario === "drift") return receipt(body, { idempotency_key: "0".repeat(64) });
      if (scenario === "next-version") return receipt(body, { contract_version: "2.1.0", extra: { kept: true } });
      return receipt(body);
    },
  });
}

/** Prose the shape of a real report: headings, code spans, paths, a command and its output. */
function report(bytes: number): string {
  const paragraphs = [
    "## What happened\n\nRunning `bun test ./tests` after an edit to `src/cli/args.ts` was refused by the pre-edit hook, although the rule it cites allows a change inside a test fixture. The hook reads the path before it resolves the worktree, so `.claude/worktrees/feature-a/tests/fixtures/x.ts` counts as source.\n\n",
    "## Expected\n\nThe hook resolves the path against `git rev-parse --show-toplevel` first, and then applies the rule. A fixture edit goes through and the suite runs.\n\n",
    "## What I tried\n\n1. Re-ran the command from the repository root: the same refusal.\n2. Moved the file up one directory: accepted, but the test no longer finds it.\n3. Read `hooks/process-rules.py`: the check is on the raw argument — not the resolved one.\n\n",
    "The workaround costs about four turns each time. It also leaves a stray file behind when the session ends early, which the next `git status` then reports as untracked.\n\n",
  ];
  let out = "";
  for (let i = 0; out.length < bytes; i++) out += paragraphs[i % paragraphs.length];
  return out.slice(0, bytes);
}

/** A test runner's log: timestamps, paths, hashes, stack frames, the odd non-ASCII mark. */
function log(bytes: number): string {
  let out = "";
  for (let i = 0; out.length < bytes; i++) {
    const sha = createHash("sha1").update(String(i)).digest("hex");
    out += `2026-11-0${(i % 9) + 1}T10:${String(i % 60).padStart(2, "0")}:07.${String(i * 7 % 1000).padStart(3, "0")}Z INFO  runner: tests/args-${i}.test.ts at ${sha.slice(0, 12)}\n`;
    if (i % 4 === 1) out += `  ✓ parses "--flag=value" for row ${i} [${(i * 13) % 90}ms]\n`;
    if (i % 7 === 3) out += `error: expect(received).toBe(expected)\n\tat parseRow (/work/repo/src/cli/args.ts:${200 + i}:17)\n\tat async <anonymous> (/work/repo/tests/args-${i}.test.ts:42:5)\n`;
  }
  return out.slice(0, bytes);
}

function git(cwd: string, home: string, ...args: string[]): void {
  const at = "2026-01-02T03:04:05Z";
  const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? "", HOME: home, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at, GIT_CONFIG_NOSYSTEM: "1" },
  });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

function makeRepo(dir: string, home: string, origin: string | null): void {
  mkdirSync(join(dir, "src", "deep"), { recursive: true });
  git(dir, home, "init", "-q", "-b", "main");
  for (let i = 0; i < 40; i++) writeFileSync(join(dir, "src", i % 3 === 0 ? "deep" : "", `file-${i}.ts`), `export const value${i} = ${i};\n`.repeat(20));
  writeFileSync(join(dir, "README.md"), "# widget\n");
  git(dir, home, "add", "--", "src", "README.md");
  git(dir, home, "commit", "-q", "-m", "first");
  if (origin !== null) git(dir, home, "remote", "add", "origin", origin);
  writeFileSync(join(dir, "src", "file-1.ts"), "export const value1 = 2;\n");
}

/** A HOME with a login and a device id already minted. */
function makeHome(dir: string, config: unknown, mode = 0o600): string {
  mkdirSync(join(dir, ".eris"), { recursive: true });
  const path = join(dir, ".eris", "yaks.json");
  if (config !== undefined) {
    writeFileSync(path, typeof config === "string" ? config : `${JSON.stringify(config, null, 2)}\n`);
    chmodSync(path, mode);
  }
  writeFileSync(join(dir, ".eris", "device-id"), "3f0c2a4e-7d1b-4c55-9a83-5e6f7a8b9c0d\n", { mode: 0o600 });
  return dir;
}

export async function setup(dir: string): Promise<Fixture> {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const recorded: string[] = [];
  const server = gateway(recorded);
  const base = `http://127.0.0.1:${server.port}`;

  const home = makeHome(join(dir, "home"), { url: base, token: TOKEN });
  const repo = join(dir, "repo");
  makeRepo(repo, home, "https://github.com/example/widget.git");
  const manifestRepo = join(dir, "manifest-repo");
  makeRepo(manifestRepo, home, "git@gitlab.example.com:group/sub/widget.git");
  writeFileSync(join(manifestRepo, "eris.yaml"), "# the service\nservice: widget-api\nrepo:\n  default_branch: main\n");
  const plain = join(dir, "plain");
  mkdirSync(join(plain, ".git"), { recursive: true });
  writeFileSync(join(plain, ".git", "HEAD"), "not a repository\n");

  const body3k = report(3_000);
  const evidence10k = log(10_000);
  const files = join(dir, "files");
  mkdirSync(files);
  const file = (name: string, text: string | Uint8Array): string => {
    writeFileSync(join(files, name), text);
    return join(files, name);
  };
  const evidenceFile = file("evidence.log", evidence10k);
  const bodyFile = file("body.md", body3k);

  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    SHELL: "/bin/zsh",
    LANG: "en_US.UTF-8",
    ERIS_DIR: "/r",
    ERIS_CACHE_DIR: ORACLE_CACHE,
    CLAUDECODE: "1",
    AI_AGENT: "claude-code_2-1-222_agent",
    CLAUDE_AGENT_SDK_VERSION: "0.3.222",
    CLAUDE_CODE_ENTRYPOINT: "cli",
    CLAUDE_CODE_SESSION_ID: "5b8f0e9c-1f2a-4d3b-8c4d-9e0f1a2b3c4d",
    CLAUDE_CODE_HOST_SESSION_ID: "local_7c1d",
  };
  const cases: Case[] = [];
  const add = (name: string, argv: string[], over: Partial<Case> = {}, envOver: Record<string, string | undefined> = {}): void => {
    const merged: Record<string, string | undefined> = { ...env, ...envOver };
    cases.push({ name, argv, cwd: repo, ...over, env: Object.fromEntries(Object.entries(merged).filter((e): e is [string, string] => e[1] !== undefined)) });
  };
  const at = (scenario: string): Record<string, string> => ({ ERIS_YAKS_URL: `${base}/s/${scenario}` });
  const say = ["--summary", "the pre-edit hook refuses a legal fixture edit", "--body", "It read the raw path."];

  add("issue-real", ["yak", "issue", "--summary", "the pre-edit hook refuses a fixture edit inside a worktree", "--body", body3k, "--evidence-file", evidenceFile], { bench: true });

  add("issue-json", ["yak", "issue", ...say, "--output", "json"]);
  add("json-flag-first", ["--json", "yak", "suggest", ...say]);
  add("suggest", ["yak", "suggest", ...say]);
  add("joined-values", ["yak", "issue", "--summary=--dash led", "--body=b", "--evidence=e"]);
  add("body-file", ["yak", "issue", "--summary", "s", "--body-file", bodyFile, "--evidence-file", evidenceFile, "--json"]);
  add("body-stdin", ["yak", "issue", "--summary", "s", "--body-file", "-", "--json"], { stdin: `${body3k}\n\n` });
  add("evidence-stdin", ["yak", "issue", ...say, "--evidence-file", "-", "--json"], { stdin: "one\r\ntwo\ttab\n" });
  add("evidence-empty-file", ["yak", "issue", ...say, "--evidence-file", file("empty", ""), "--json"]);
  add("text-escapes", ["yak", "issue", "--summary", 'q" b\\ / <é> 😀 \u007f \u2028', "--body", "a\u0001\b\f\n\r\t\u001fz", "--json"]);
  add("bom-file", ["yak", "issue", "--summary", "s", "--body-file", file("bom", "\uFEFFhello"), "--json"]);
  add("bom-stdin", ["yak", "issue", "--summary", "s", "--body-file", "-", "--json"], { stdin: "\uFEFFhello" });
  add("invalid-utf8-file", ["yak", "issue", "--summary", "s", "--body-file", file("latin", new Uint8Array([97, 0xe9, 98, 0xf0, 0x9f, 0x98, 99, 0xc0, 0x80, 0xed, 0xa0, 0x80])), "--json"]);
  add("manifest-service", ["yak", "issue", ...say, "--json"], { cwd: manifestRepo });
  add("manifest-from-subdir", ["yak", "issue", ...say, "--json"], { cwd: join(manifestRepo, "src", "deep") });
  const brokenRepo = join(dir, "broken-manifest-repo");
  makeRepo(brokenRepo, home, "https://github.com/example/widget");
  writeFileSync(join(brokenRepo, "eris.yaml"), "service: [unclosed\n");
  add("manifest-malformed", ["yak", "issue", ...say], { cwd: brokenRepo });
  const localOrigin = join(dir, "local-origin-repo");
  makeRepo(localOrigin, home, "/srv/git/widget.git");
  add("origin-local-path", ["yak", "issue", ...say, "--json"], { cwd: localOrigin });
  const noOrigin = join(dir, "no-origin-repo");
  makeRepo(noOrigin, home, null);
  add("origin-absent", ["yak", "issue", ...say, "--json"], { cwd: noOrigin });
  for (const [name, text] of [["number", "service: 42\n"], ["quoted", "service: \"42\" # why\n"], ["empty", ""], ["comment", "# nothing\n"], ["null", "service: ~\n"], ["nested", "service: {name: x}\n"], ["list", "- service\n"], ["block", "service: >-\n  folded\n  name\n"], ["date", "service: 2026-01-02\n"], ["yes", "service: yes\n"], ["hex", "service: 0x1F\n"], ["inf", "service: .inf\n"], ["exp", "service: 1e3\n"], ["bom", "\uFEFFservice: marked\n"]] as const) {
    mkdirSync(join(manifestRepo, name));
    writeFileSync(join(manifestRepo, name, "eris.yaml"), text);
    add(`manifest-${name}`, ["yak", "issue", ...say, "--json"], { cwd: join(manifestRepo, name) });
  }
  // Where the walk up to a manifest stops: a linked worktree's `.git` file, a symlinked `.git`, and a stray empty one, which stops nothing.
  for (const name of ["linked", "symlinked", "stray"]) {
    const at = join(manifestRepo, `walk-${name}`);
    mkdirSync(join(at, "sub"), { recursive: true });
    if (name === "linked") writeFileSync(join(at, ".git"), `gitdir: ${join(manifestRepo, ".git")}\n`);
    if (name === "symlinked") symlinkSync(join(manifestRepo, ".git"), join(at, ".git"));
    if (name === "stray") mkdirSync(join(at, ".git"));
    add(`manifest-walk-${name}`, ["yak", "issue", ...say, "--json"], { cwd: join(at, "sub") });
  }
  const shim = (name: string, script: string): string => {
    const at = join(dir, "bin", name);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "git"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return `${at}:${env.PATH}`;
  };
  add("git-hangs", ["yak", "issue", ...say, "--json"], {}, { PATH: shim("hang", "exec sleep 5") });
  add("git-status-hangs", ["yak", "issue", ...say, "--json"], {}, { PATH: shim("slow", 'if [ "$1" = status ]; then exec sleep 5; fi; echo "$2"') });
  add("git-fails", ["yak", "issue", ...say, "--json"], {}, { PATH: shim("fail", "echo out; exit 3") });
  add("git-missing", ["yak", "issue", ...say, "--json"], {}, { PATH: join(dir, "nowhere") });
  add("not-a-git-repo", ["yak", "issue", ...say, "--json"], { cwd: plain }, { GIT_CEILING_DIRECTORIES: dir });
  add("shell-execution-id", ["yak", "issue", ...say], {}, { CLAUDE_CODE_SESSION_ID: undefined, CLAUDE_CODE_HOST_SESSION_ID: undefined, CLAUDECODE: undefined, AI_AGENT: undefined, CLAUDE_AGENT_SDK_VERSION: undefined, CLAUDE_CODE_ENTRYPOINT: undefined, SHELL: undefined });
  add("execution-id-override", ["yak", "issue", ...say, "--json"], {}, { ERIS_YAK_EXECUTION_ID: "task-7" });
  add("host-session", ["yak", "issue", ...say, "--json"], {}, { CLAUDE_CODE_SESSION_ID: undefined });
  add("env-token", ["yak", "issue", ...say, "--json"], {}, { HOME: makeHome(join(dir, "home-bare"), undefined), ERIS_YAKS_TOKEN: TOKEN, ERIS_YAKS_URL: `${base}/` });

  const secret = `export GITHUB_TOKEN=${GITHUB}\nAuthorization: Bearer ${GITHUB}\n`;
  add("redacted", ["yak", "issue", "--summary", "a token in the log", "--body", `see:\n${secret}`, "--evidence", `password: hunter22hunter22\n${secret}`]);
  add("redacted-json", ["yak", "issue", "--summary", "a token in the log", "--body", `see:\n${secret}`, "--json"]);
  add("redacted-origin", ["yak", "issue", ...say, "--json"], { cwd: join(dir, "secret-repo") });
  makeRepo(join(dir, "secret-repo"), home, `https://robot:${GITHUB}@github.com/example/widget.git`);
  add("redaction-overflow", ["yak", "issue", "--summary", `password=abcd1234 ${"x".repeat(178)}`, "--body", "b"]);
  add("already-marked", ["yak", "issue", "--summary", `${REDACTED_MARK}pem» stays`, "--body", "b", "--json"]);

  add("no-redact", ["yak", "issue", "--summary", "s", "--body", secret, "--no-redact"]);
  add("no-redact-json", ["yak", "issue", "--summary", "s", "--body", secret, "--no-redact", "--json"]);
  add("no-redact-misuse", ["yak", "issue", "--body", "b", "--no-redact"]);
  add("repro", ["yak", "issue", ...say, "--repro", `curl -H "Authorization: Bearer ${GITHUB}" https://example.com`, "--json"]);
  add("repro-too-long", ["yak", "issue", ...say, "--repro", "x ".repeat(1_001)]);
  add("vendor", ["yak", "issue", "--summary", "eris yak drops a flag", "--body", "b", "--vendor"], {}, at("parked"));
  add("vendor-unowned", ["yak", "issue", "--summary", "myerisx drops a flag", "--body", "b", "--vendor"]);

  add("replay", ["yak", "issue", ...say], {}, at("replay"));
  add("replay-json", ["yak", "issue", ...say, "--json"], {}, at("replay"));
  add("key-drift", ["yak", "issue", ...say], {}, at("drift"));
  add("key-drift-json", ["yak", "issue", ...say, "--json"], {}, at("drift"));
  add("next-contract-version", ["yak", "issue", ...say, "--json"], {}, at("next-version"));
  add("parked", ["yak", "issue", ...say], {}, at("parked"));
  add("parked-json", ["yak", "issue", ...say, "--json"], {}, at("parked"));
  add("status-unavailable", ["yak", "issue", ...say, "--json"], {}, at("status-500"));
  add("status-wrong-shape", ["yak", "issue", ...say, "--json"], {}, at("status-shape"));

  for (const code of [400, 401, 402, 403, 404, 413, 422, 429, 500, 503]) add(`answer-${code}`, ["yak", "issue", ...say], {}, at(`status-code-${code}`));
  add("answer-401-json", ["yak", "issue", ...say, "--json"], {}, at("status-code-401"));
  add("answer-redirect", ["yak", "issue", ...say], {}, at("redirect"));
  add("answer-not-json", ["yak", "issue", ...say], {}, at("not-json"));
  add("answer-wrong-shape", ["yak", "issue", ...say], {}, at("wrong-shape"));
  add("answer-too-large", ["yak", "issue", ...say], {}, at("large"));
  add("answer-too-large-500", ["yak", "issue", ...say], {}, at("large-500"));
  add("unreachable", ["yak", "issue", ...say], {}, { ERIS_YAKS_URL: "http://127.0.0.1:9" });

  add("signed-out", ["yak", "issue", ...say], {}, { HOME: join(dir, "home-bare") });
  add("signed-out-json", ["yak", "issue", ...say, "--json"], {}, { HOME: join(dir, "home-bare") });
  add("config-permissive", ["yak", "issue", ...say], {}, { HOME: makeHome(join(dir, "home-open"), { url: base, token: TOKEN }, 0o644) });
  mkdirSync(join(dir, "home-linked", ".eris"), { recursive: true });
  for (const name of ["yaks.json", "device-id"]) symlinkSync(join(home, ".eris", name), join(dir, "home-linked", ".eris", name));
  add("config-symlinked", ["yak", "issue", ...say], {}, { HOME: join(dir, "home-linked") });
  add("config-malformed", ["yak", "issue", ...say], {}, { HOME: makeHome(join(dir, "home-bad"), "{nope") });
  add("config-not-object", ["yak", "issue", ...say, "--json"], {}, { HOME: makeHome(join(dir, "home-list"), "[1]") });
  add("env-token-without-url", ["yak", "issue", ...say], {}, { HOME: join(dir, "home-bare"), ERIS_YAKS_TOKEN: TOKEN });
  add("url-cleartext", ["yak", "issue", ...say], {}, { ERIS_YAKS_URL: "http://example.com" });
  add("url-query", ["yak", "issue", ...say], {}, { ERIS_YAKS_URL: `${base}/?a=1` });

  add("summary-missing", ["yak", "issue", "--body", "b"]);
  add("summary-missing-json", ["yak", "issue", "--body", "b", "--json"]);
  add("body-missing", ["yak", "issue", "--summary", "s"]);
  add("body-stdin-empty", ["yak", "issue", "--summary", "s", "--body-file", "-"], { stdin: "" });
  add("body-conflict", ["yak", "issue", "--summary", "s", "--body", "b", "--body-file", "x"]);
  add("evidence-conflict", ["yak", "issue", "--summary", "s", "--body", "b", "--evidence", "b", "--evidence-file", "x"]);
  add("stdin-conflict", ["yak", "issue", "--body-file", "-", "--evidence-file", "-"], { stdin: "x" });
  add("body-file-missing", ["yak", "issue", "--summary", "s", "--body-file", "./no/such file"]);
  add("body-file-directory", ["yak", "issue", "--summary", "s", "--body-file", files]);
  add("evidence-file-missing", ["yak", "issue", "--summary", "s", "--body", "b", "--evidence-file", "/no/such"]);
  add("unknown-flag", ["yak", "issue", ...say, "--sumary", "x"]);
  add("unknown-flag-withheld", ["yak", "issue", ...say, `--${"Q7".repeat(9)}=x`]);
  add("unexpected-value", ["yak", "issue", ...say, "--vendor=1"]);
  add("repeated-flag", ["yak", "issue", ...say, "--summary", "again"]);
  add("missing-value-end", ["yak", "issue", "--summary"]);
  add("missing-value-flag", ["yak", "issue", "--summary", "--body", "b"]);
  add("missing-value-terminator", ["yak", "issue", "--summary", "--", "x"]);
  add("missing-value-joined", ["yak", "issue", "--summary="]);
  add("positional-first", ["yak", "issue", "something broke here"]);
  add("positional-after-flag", ["yak", "issue", "--summary", "two", "words here", "--json"]);
  add("positional-plain", ["yak", "suggest", "text"]);
  add("summary-too-long", ["yak", "issue", "--summary", "x".repeat(201), "--body", "b"]);
  add("summary-too-long-json", ["yak", "issue", "--summary", "x".repeat(201), "--body", "b", "--json"]);
  add("summary-at-limit-astral", ["yak", "issue", "--summary", "😀".repeat(100), "--body", "b", "--json"]);
  add("summary-too-long-astral", ["yak", "issue", "--summary", "😀".repeat(101), "--body", "b"]);
  add("body-too-long", ["yak", "issue", "--summary", "s", "--body", "x".repeat(4_001)]);
  add("evidence-too-long", ["yak", "issue", "--summary", "s", "--body", "b", "--evidence", "x ".repeat(10_001)]);
  add("session-id-too-long", ["yak", "issue", ...say], {}, { CLAUDE_CODE_SESSION_ID: "s".repeat(201) });
  add("payload-too-large", ["yak", "issue", ...say], {}, { AI_AGENT: "a b ".repeat(70_000) });
  add("help-issue", ["yak", "issue", "--nope", "--help"]);
  add("help-suggest", ["yak", "suggest", "-h"]);

  return {
    cases,
    bodies: () => recorded.splice(0),
    stop: async () => {
      await server.stop(true);
    },
  };
}
