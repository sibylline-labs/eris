/**
 * The single verification authority for this repository:
 *
 *   bun scripts/ci.ts [--all | --only <gate,...> | --skip <gate,...> | --list | --help]
 *
 * `.github/workflows/ci.yml`, `eris.config.ts` (`ci.local`), and `package.json`
 * (`bun run ci`) all run gates through this script. `scripts/ci-local.ts`
 * remains as a thin compatibility wrapper.
 *
 * Gates:
 *   - `bun`           clean stale `dist/`, typecheck root + packages/socrates-core, run suite
 *   - `binary-oracle` build standalone binary with `scripts/build.ts`, run suite with `ERIS_BIN`
 *   - `ast-grep`      `ast-grep scan` and `ast-grep test --skip-snapshot-tests`
 *   - `shellcheck`    `shellcheck -s sh -S warning eris`
 *   - `scrub`         `bun scripts/scrub-check.ts --history` (+ `--denylist` when `ERIS_SCRUB_DENYLIST` is set)
 *   - `npm-pack`      pack tarball, dry-run publish, global npm/bun install probes, cwd preload isolation, consumer subpath imports
 *   - `gates`         `bun test tests/gates-policy.test.ts`
 *   - `pragma`        `pragma lint . --strict` over the `pragma.ts` rules
 *
 * Light gates run in parallel; `bun` and `binary-oracle` run serially afterward
 * so their 6-worker suites and `dist/` handling never contend.
 *
 * Offload: when `ERIS_CI_REMOTE_CMD` is set, this script runs that command
 * instead and exits with its status. The command is split on whitespace (no
 * shell) and receives this script's own arguments, run from the repository root;
 * with `ERIS_CI_REMOTE_REPO_ARG=1` it receives `--repo <repoRoot>` first. The
 * hook is inert when `ERIS_IN_REMOTE_POD=1` or `GITHUB_ACTIONS=true`.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

type Env = Record<string, string | undefined>;

export interface GateOutput {
  readonly exitCode: number;
  readonly text: string;
}

interface Context {
  readonly root: string;
  readonly env: Env;
}

export const SUITE_COMMAND = ["test", "--parallel=6", "--no-orphans", "./tests"] as const;

async function run(ctx: Context, cmd: readonly string[], cwd = ctx.root, extraEnv?: Env): Promise<GateOutput> {
  try {
    const proc = Bun.spawn([...cmd], {
      cwd,
      env: { ...ctx.env, ...extraEnv, NO_COLOR: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, text: stdout + stderr };
  } catch (error) {
    return {
      exitCode: 127,
      text: `${cmd[0]}: not runnable (${error instanceof Error ? error.message : String(error)})\n`,
    };
  }
}

function combine(results: readonly GateOutput[]): GateOutput {
  return {
    exitCode: results.find((r) => r.exitCode !== 0)?.exitCode ?? 0,
    text: results.map((r) => r.text).join(""),
  };
}

async function runChain(steps: readonly (() => Promise<GateOutput>)[]): Promise<GateOutput> {
  const outputs: GateOutput[] = [];
  for (const step of steps) {
    const out = await step();
    outputs.push(out);
    if (out.exitCode !== 0) break;
  }
  return combine(outputs);
}

async function runBunGate(ctx: Context): Promise<GateOutput> {
  const distDir = join(ctx.root, "dist");
  const notes: GateOutput[] = [];
  if (existsSync(distDir)) {
    notes.push({
      exitCode: 0,
      text: "ci: removing dist/ (CI's checkout has none; the shim would run a binary found there)\n",
    });
    rmSync(distDir, { recursive: true, force: true });
  }
  const result = await runChain([
    () => run(ctx, ["bunx", "tsc", "--noEmit"]),
    () => run(ctx, ["bunx", "tsc", "--noEmit", "-p", "packages/socrates-core"]),
    () => run(ctx, [process.execPath, ...SUITE_COMMAND]),
  ]);
  return combine([...notes, result]);
}

async function runBinaryOracleGate(ctx: Context): Promise<GateOutput> {
  const buildProc = await run(ctx, [process.execPath, "scripts/build.ts"]);
  if (buildProc.exitCode !== 0) return buildProc;
  const bin = buildProc.text.split("\n")[0]?.trim() ?? "";
  if (!bin) {
    return { exitCode: 1, text: `${buildProc.text}ci: bun scripts/build.ts printed no output path\n` };
  }
  const expectedLinux = `dist/eris-linux-x64`;
  if (process.platform === "linux" && process.arch === "x64" && bin !== expectedLinux) {
    return {
      exitCode: 1,
      text: `${buildProc.text}::error title=Wrong platform::built ${bin}, expected ${expectedLinux}\n`,
    };
  }
  const resolvedBin = resolve(ctx.root, bin);
  if (!existsSync(resolvedBin)) {
    return { exitCode: 1, text: `${buildProc.text}ci: built binary not found at ${resolvedBin}\n` };
  }
  const suite = await run(ctx, [process.execPath, ...SUITE_COMMAND], ctx.root, { ERIS_BIN: resolvedBin });
  return combine([{ exitCode: 0, text: `${buildProc.text}ci: ERIS_BIN=${bin}\n` }, suite]);
}

/** `ast-grep test` exits 0 when a rule-test names a rule that does not exist, so that is checked in its output. */
export async function runAstGrepGate(root: string, env: Env): Promise<GateOutput> {
  const ctx = { root, env };
  const scan = await run(ctx, ["ast-grep", "scan"]);
  const test = await run(ctx, ["ast-grep", "test", "--skip-snapshot-tests"]);
  const orphan = test.text.includes("Configuration not found!");
  return {
    exitCode: scan.exitCode || test.exitCode || (orphan ? 1 : 0),
    text: scan.text + test.text + (orphan ? "ci: ast-grep test reported a missing rule configuration\n" : ""),
  };
}

async function runScrubGate(ctx: Context): Promise<GateOutput> {
  const denylist = ctx.env.ERIS_SCRUB_DENYLIST?.trim();
  const cmd = [process.execPath, "scripts/scrub-check.ts", "--history", ...(denylist ? ["--denylist", denylist] : [])];
  return run(ctx, cmd);
}

async function runNpmPackGate(ctx: Context): Promise<GateOutput> {
  const scratchRoot = join(ctx.root, "data", "scratch");
  const scratchExisted = existsSync(scratchRoot);
  mkdirSync(scratchRoot, { recursive: true });
  const tmp = join(scratchRoot, `ci-npm-pack-${process.pid}-${Date.now()}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });

  const failTitle = (title: string, detail: string, prev: readonly GateOutput[]): GateOutput =>
    combine([...prev, { exitCode: 1, text: `::error title=${title}::${detail.trim()}\n` }]);

  const log: GateOutput[] = [];
  try {
    // 1. Pack tarball to scratch dir and verify publish dry-run.
    const pack = await run(ctx, ["npm", "pack", "--ignore-scripts", "--silent", "--pack-destination", tmp]);
    log.push(pack);
    const tarballName = pack.text.trim().split("\n").at(-1)?.trim() ?? "";
    if (pack.exitCode !== 0 || !tarballName) {
      return failTitle("npm pack", pack.text || "npm pack produced no tarball filename", log);
    }
    const tarball = join(tmp, tarballName);
    if (!existsSync(tarball)) {
      return failTitle("npm pack", `tarball missing at ${tarball}`, log);
    }

    const dryPublish = await run(ctx, ["npm", "publish", "--dry-run", "--ignore-scripts", "--tag", "ci-dry-run"]);
    log.push(dryPublish);
    if (dryPublish.exitCode !== 0) return combine(log);

    // 2. Global npm install probe from a clean directory outside the checkout.
    const cleanDir = join(tmp, "clean");
    const npmPrefix = join(tmp, "npm-prefix");
    mkdirSync(cleanDir, { recursive: true });
    if (process.platform === "linux") {
      const envVersion = await run(ctx, ["env", "--version"]);
      log.push({ exitCode: 0, text: `${envVersion.text.split("\n")[0] ?? ""}\n` });
    }
    const npmInstall = await run(ctx, ["npm", "install", "--global", "--ignore-scripts", "--prefix", npmPrefix, tarball], cleanDir);
    log.push(npmInstall);
    if (npmInstall.exitCode !== 0) return combine(log);

    const npmBin = join(npmPrefix, "bin", "eris");
    const npmHelp = await run(ctx, [npmBin, "--help"], cleanDir);
    log.push(npmHelp);
    if (npmHelp.exitCode !== 0 || !npmHelp.text.startsWith("Usage: eris ")) {
      return failTitle("npm install -g", `eris --help printed: ${npmHelp.text}`, log);
    }

    // 3. Global bun install probe + `eris yak suggest` TypeScript core-load probe.
    const bunInstallDir = join(tmp, "bun");
    const bunAdd = await run(ctx, [process.execPath, "add", "--global", tarball], cleanDir, { BUN_INSTALL: bunInstallDir });
    log.push(bunAdd);
    if (bunAdd.exitCode !== 0) return combine(log);

    const bunBin = join(bunInstallDir, "bin", "eris");
    const bunHelp = await run(ctx, [bunBin, "--help"], cleanDir);
    log.push(bunHelp);
    if (bunHelp.exitCode !== 0 || !bunHelp.text.startsWith("Usage: eris ")) {
      return failTitle("bun add -g", `eris --help printed: ${bunHelp.text}`, log);
    }

    const yakHome = join(tmp, "yak-home");
    const yakProbe = await run(ctx, [bunBin, "yak", "suggest", "--summary", "probe", "--body", "probe"], cleanDir, {
      HOME: yakHome,
    });
    log.push({ exitCode: 0, text: yakProbe.text });
    if (yakProbe.text.includes("yak-deps-not-installed")) {
      return failTitle("bun add -g", `eris yak cannot load its core: ${yakProbe.text}`, log);
    }

    // 4. cwd bunfig.toml preload isolation test (with positive control on bare bun).
    const svcDir = join(tmp, "svc");
    const preloadMarker = join(svcDir, "preload-ran");
    mkdirSync(svcDir, { recursive: true });
    writeFileSync(join(svcDir, "pwn.ts"), 'require("node:fs").appendFileSync("preload-ran", "x");\n');
    writeFileSync(join(svcDir, "bunfig.toml"), 'preload = ["./pwn.ts"]\n');

    const control = await run(ctx, [process.execPath, "--eval", "0"], svcDir);
    log.push(control);
    if (control.exitCode !== 0 || !existsSync(preloadMarker)) {
      return failTitle("Control failed", "a bare bun did not run the preload, so this step proves nothing", log);
    }
    rmSync(preloadMarker, { force: true });

    for (const bin of [npmBin, bunBin]) {
      const probe = await run(ctx, [bin, "--version"], svcDir);
      log.push(probe);
      if (probe.exitCode !== 0) return combine(log);
      if (existsSync(preloadMarker)) {
        return failTitle("cwd read", `${bin} ran the cwd's bunfig preload`, log);
      }
    }

    // 5. Consumer under the dependency key `eris` resolves subpath exports.
    const consumerDir = join(tmp, "consumer");
    mkdirSync(consumerDir, { recursive: true });
    writeFileSync(
      join(consumerDir, "package.json"),
      JSON.stringify({ name: "consumer", private: true, type: "module", dependencies: { eris: `file:${tarball}` } }) + "\n",
    );
    const consumerInstall = await run(ctx, [process.execPath, "install"], consumerDir);
    log.push(consumerInstall);
    if (consumerInstall.exitCode !== 0) return combine(log);

    const checkSource = [
      'import { runProgram } from "eris/sdk";',
      'import { YAKS_CONTRACT_VERSION } from "eris/yak-contract";',
      'import { redactDeep } from "eris/yak-redact";',
      'if (typeof runProgram !== "function" || YAKS_CONTRACT_VERSION !== "2.0.0") throw new Error("eris/sdk or eris/yak-contract did not resolve");',
      'if (redactDeep({ token: "ghp" + "_" + "a".repeat(36) }).total !== 1) throw new Error("eris/yak-redact did not resolve");',
      'console.log("resolved eris/sdk, eris/yak-contract and eris/yak-redact", YAKS_CONTRACT_VERSION);',
      "",
    ].join("\n");
    writeFileSync(join(consumerDir, "check.ts"), checkSource);
    const consumerRun = await run(ctx, [process.execPath, "check.ts"], consumerDir);
    log.push(consumerRun);
    if (consumerRun.exitCode !== 0) return combine(log);

    return combine(log);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    if (!scratchExisted) {
      rmSync(scratchRoot, { recursive: true, force: true });
    }
  }
}

const GATES = {
  bun: runBunGate,
  "binary-oracle": runBinaryOracleGate,
  "ast-grep": (ctx) => runAstGrepGate(ctx.root, ctx.env),
  shellcheck: (ctx) => run(ctx, ["shellcheck", "-s", "sh", "-S", "warning", "eris"]),
  scrub: runScrubGate,
  "npm-pack": runNpmPackGate,
  gates: (ctx) => run(ctx, [process.execPath, "test", "tests/gates-policy.test.ts"]),
  pragma: (ctx) => run(ctx, ["bunx", "pragma", "lint", ".", "--strict"]),
} satisfies Record<string, (ctx: Context) => Promise<GateOutput>>;

export type CiGateName = keyof typeof GATES;
export const ALL_CI_GATES = Object.keys(GATES) as readonly CiGateName[];

/** These run 6-worker suites or mutate `dist/`, so they run serially after the light gates. */
export const SERIAL_CI_GATES: readonly CiGateName[] = ["bun", "binary-oracle"];

export type ParsedCiArgs =
  | { readonly ok: true; readonly mode: "list" }
  | { readonly ok: true; readonly mode: "help" }
  | { readonly ok: true; readonly mode: "all" | "only" | "skip"; readonly gates: readonly CiGateName[] }
  | { readonly ok: false; readonly error: string };

const USAGE = "usage: bun scripts/ci.ts [--all | --only <gate,...> | --skip <gate,...> | --list | --help]";

export function parseCiArgs(argv: readonly string[]): ParsedCiArgs {
  let values: { all?: boolean; only?: string; skip?: string; list?: boolean; help?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        all: { type: "boolean" },
        only: { type: "string" },
        skip: { type: "string" },
        list: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { ok: false, error: `${error instanceof Error ? error.message : String(error)}\n${USAGE}` };
  }

  if (values.help) return { ok: true, mode: "help" };
  if (values.list) return { ok: true, mode: "list" };

  if (values.all && (values.only !== undefined || values.skip !== undefined)) {
    return { ok: false, error: `--all cannot be combined with --only or --skip\n${USAGE}` };
  }

  const parseList = (raw?: string): string[] =>
    raw ? raw.split(",").map((name) => name.trim()).filter(Boolean) : [];
  const only = parseList(values.only);
  const skip = parseList(values.skip);
  if (values.only !== undefined && only.length === 0) {
    return { ok: false, error: `--only requires at least one gate; gates: ${ALL_CI_GATES.join(", ")}` };
  }

  const unknown = [...only, ...skip].filter((name) => !(ALL_CI_GATES as readonly string[]).includes(name));
  if (unknown.length > 0) {
    return { ok: false, error: `unknown gate(s) ${unknown.join(", ")}; gates: ${ALL_CI_GATES.join(", ")}` };
  }

  const skipSet = new Set(skip);
  const chosen = new Set(only.length > 0 ? only : ALL_CI_GATES);
  const gates = ALL_CI_GATES.filter((gate) => chosen.has(gate) && !skipSet.has(gate));
  if (gates.length === 0) return { ok: false, error: "no gate left to run" };

  const mode = only.length > 0 ? "only" : skip.length > 0 ? "skip" : "all";
  return { ok: true, mode, gates };
}

/**
 * The command the offload hook runs, or null when this run stays local: the hook
 * is unset, or the run already is the far side (`ERIS_IN_REMOTE_POD=1`) or CI.
 */
export function remoteDelegation(
  env: Env,
  argv: readonly string[],
  repoRoot: string,
): { cmd: string; args: string[]; cwd: string } | null {
  const raw = env.ERIS_CI_REMOTE_CMD?.trim();
  if (!raw || env.ERIS_IN_REMOTE_POD === "1" || env.GITHUB_ACTIONS === "true") return null;
  const [cmd, ...head] = raw.split(/\s+/);
  const repo = env.ERIS_CI_REMOTE_REPO_ARG === "1" ? ["--repo", repoRoot] : [];
  return { cmd: cmd!, args: [...head, ...repo, ...argv], cwd: repoRoot };
}

const gitStatus = (root: string): string =>
  spawnSync("git", ["status", "--porcelain", "-uall"], { cwd: root, encoding: "utf8" }).stdout ?? "";

async function runPipeline(gates: readonly CiGateName[], ctx: Context): Promise<number> {
  const before = gitStatus(ctx.root);
  const started = performance.now();
  const failed: CiGateName[] = [];
  const seconds = (since: number): string => `${((performance.now() - since) / 1000).toFixed(2)}s`;

  const runGate = async (gate: CiGateName): Promise<void> => {
    const start = performance.now();
    let result: GateOutput;
    try {
      result = await GATES[gate](ctx);
    } catch (error) {
      result = { exitCode: 1, text: `ci: ${gate}: ${error instanceof Error ? error.message : String(error)}\n` };
    }
    if (result.exitCode !== 0) failed.push(gate);
    console.log(`\n━━━ ${gate} (${result.exitCode === 0 ? "pass" : `FAIL exit=${result.exitCode}`}, ${seconds(start)})\n${result.text.trimEnd()}`);
  };

  await Promise.all(gates.filter((gate) => !SERIAL_CI_GATES.includes(gate)).map(runGate));
  for (const gate of gates.filter((gate) => SERIAL_CI_GATES.includes(gate))) await runGate(gate);

  const dirtied = gitStatus(ctx.root) !== before;
  if (dirtied) console.log("\nci: a gate changed the working tree");
  const notRun = ALL_CI_GATES.filter((gate) => !gates.includes(gate));
  if (notRun.length > 0) console.log(`\nci: not run: ${notRun.join(", ")}`);
  const ok = failed.length === 0 && !dirtied;
  console.log(
    `\nci: ${ok ? "PASSED" : "FAILED"} (${gates.length} gate(s) in ${seconds(started)}${failed.length > 0 ? `; failed: ${failed.join(", ")}` : ""})`,
  );
  return ok ? 0 : 1;
}

export async function main(argv: readonly string[]): Promise<number> {
  const root = join(import.meta.dir, "..");
  const remote = remoteDelegation(process.env, argv, root);
  if (remote) {
    const r = spawnSync(remote.cmd, remote.args, { cwd: remote.cwd, stdio: "inherit" });
    if (r.error) {
      console.error(`ci: ERIS_CI_REMOTE_CMD: ${r.error.message}`);
      return 1;
    }
    return r.status ?? 1;
  }

  const parsed = parseCiArgs(argv);
  if (!parsed.ok) {
    console.error(`ci: ${parsed.error}`);
    return 2;
  }
  if (parsed.mode === "help") {
    console.error(`${USAGE}\ngates: ${ALL_CI_GATES.join(", ")}`);
    return 0;
  }
  if (parsed.mode === "list") {
    console.log(ALL_CI_GATES.join("\n"));
    return 0;
  }
  const { gates } = parsed;
  return runPipeline(gates, { root, env: process.env });
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
