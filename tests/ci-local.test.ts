import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALL_CI_GATES, parseCiArgs, remoteDelegation, SERIAL_CI_GATES, SUITE_COMMAND } from "../scripts/ci";
import { parseManifestText } from "../src/runtime/eris-config";
import { checkoutOnly, REPO } from "./helpers/blackbox";

setDefaultTimeout(60_000);

interface CiStep {
  uses?: string;
  with?: Record<string, unknown>;
  run?: string;
}

interface CiWorkflow {
  concurrency?: { group?: string; "cancel-in-progress"?: string };
  jobs: Record<string, { "runs-on"?: string; if?: string; steps?: CiStep[] }>;
}

/**
 * `scripts/ci.ts` is the single verification authority. `ci.yml`, `eris.config.ts`,
 * `package.json`, and the `scripts/ci-local.ts` compatibility wrapper all
 * delegate to it.
 */
describe.skipIf(checkoutOnly("reads ci.yml, eris.config.ts, package.json and scripts from the checkout"))("unified ci.ts authority", () => {
  const ciText = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
  const ci = Bun.YAML.parse(ciText) as CiWorkflow;
  const erisConfig = parseManifestText("eris.config.ts", readFileSync(join(REPO, "eris.config.ts"), "utf8")) as {
    ci?: { local?: { command?: string; gates?: Record<string, { run?: string }> } };
  };
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { scripts?: Record<string, string> };

  it("defines the expected ordered gates and runs heavy suites serially", () => {
    /** When a gate is dropped or binary-oracle runs beside bun, CI loses coverage or races on dist/ and worker count. */
    expect(ALL_CI_GATES).toEqual(["bun", "binary-oracle", "ast-grep", "shellcheck", "scrub", "npm-pack", "gates", "pragma"]);
    expect(SERIAL_CI_GATES).toEqual(["bun", "binary-oracle"]);
    expect(SUITE_COMMAND).toEqual(["test", "--parallel=6", "--no-orphans", "./tests"]);
  });

  it("delegates ci.yml code gates to scripts/ci.ts on sib-8vcpu with fork fallback", () => {
    /** When ci.yml duplicates gate commands or drops fetch-depth/fork fallback, CI drifts from scripts/ci.ts or runs fork code on self-hosted runners. */
    expect(Object.keys(ci.jobs)).toEqual(["ci", "binary-oracle-macos", "gates"]);
    const ciJob = ci.jobs.ci!;
    expect(ciJob["runs-on"]).toBe(
      "${{ (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && 'sib-8vcpu' || 'ubuntu-latest' }}",
    );
    const checkout = ciJob.steps?.find((s) => s.uses?.startsWith("actions/checkout@"));
    expect(checkout?.with?.["fetch-depth"]).toBe(0);
    expect(checkout?.with?.["persist-credentials"]).toBe(false);
    expect(ciJob.steps?.some((s) => s.run?.trim() === "bun scripts/ci.ts")).toBe(true);
    expect(ciJob.steps?.some((s) => s.run?.includes("sudo install"))).toBe(false);
    expect(ci.jobs.gates?.["runs-on"]).toBe(
      "${{ (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && 'sib-4vcpu' || 'ubuntu-latest' }}",
    );
  });

  it("runs the binary oracle on the macOS runner that builds the darwin release", () => {
    /** When this job goes, or drifts to another runner than release.yml's darwin leg, a macOS-only failure of the machine-code binary first shows at release time, observed in the two parsed workflows. */
    const macos = ci.jobs["binary-oracle-macos"]!;
    const release = Bun.YAML.parse(readFileSync(join(REPO, ".github/workflows/release.yml"), "utf8")) as {
      jobs: { build: { strategy: { matrix: { include: { os: string; target: string }[] } } } };
    };
    const darwin = release.jobs.build.strategy.matrix.include.find((m) => m.target === "darwin-arm64");
    expect(macos["runs-on"]).toBe(darwin!.os);
    expect(macos.steps?.flatMap((s) => s.run ?? []).slice(-2)).toEqual(["bun scripts/build.ts", 'ERIS_BIN="$PWD/dist/eris-darwin-arm64" bun test ./tests']);
  });

  it("points package.json and eris.config.ts at scripts/ci.ts with matching gate names", () => {
    /** When package.json or eris.config.ts drifts from scripts/ci.ts, local runs and baseline recording invoke stale commands. */
    expect(pkg.scripts?.ci).toBe("bun scripts/ci.ts");
    expect(erisConfig.ci?.local?.command).toBe("bun scripts/ci.ts");
    const gates = erisConfig.ci?.local?.gates ?? {};
    expect(Object.keys(gates)).toEqual([...ALL_CI_GATES]);
    for (const gate of ALL_CI_GATES) {
      expect(gates[gate]?.run).toBe(`bun scripts/ci.ts --only ${gate}`);
    }
  });
});

describe("parseCiArgs", () => {
  it("parses --all, --only, --skip, --list and --help", () => {
    /** When CLI flag parsing drops a selector or ignores --skip, the wrong subset of gates runs silently. */
    expect(parseCiArgs([])).toEqual({ ok: true, mode: "all", gates: ALL_CI_GATES });
    expect(parseCiArgs(["--all"])).toEqual({ ok: true, mode: "all", gates: ALL_CI_GATES });
    expect(parseCiArgs(["--only", "scrub,shellcheck"])).toEqual({ ok: true, mode: "only", gates: ["shellcheck", "scrub"] });
    expect(parseCiArgs(["--skip", "bun,binary-oracle"])).toEqual({
      ok: true,
      mode: "skip",
      gates: ["ast-grep", "shellcheck", "scrub", "npm-pack", "gates", "pragma"],
    });
    expect(parseCiArgs(["--only", "scrub,shellcheck", "--skip", "scrub"])).toEqual({ ok: true, mode: "only", gates: ["shellcheck"] });
    expect(parseCiArgs(["--list"])).toEqual({ ok: true, mode: "list" });
    expect(parseCiArgs(["--help"])).toEqual({ ok: true, mode: "help" });
  });

  it("rejects unknown gates, empty results, and conflicting flags", () => {
    /** When invalid arguments pass silently, zero gates run and CI reports green. */
    expect(parseCiArgs(["--only", "nope"]).ok).toBe(false);
    expect(parseCiArgs(["--only", ""]).ok).toBe(false);
    expect(parseCiArgs(["--only", "scrub", "--skip", "scrub"]).ok).toBe(false);
    expect(parseCiArgs(["--all", "--only", "scrub"]).ok).toBe(false);
  });
});

describe("the offload hook", () => {
  const root = "/repo";

  it("hands the command this script's own arguments, from the repository root", () => {
    /** When the hook drops the argv, `--only` is lost on the far side and the whole suite runs where one gate was asked for. */
    expect(remoteDelegation({ ERIS_CI_REMOTE_CMD: "runner exec" }, ["--only", "scrub"], root)).toEqual({
      cmd: "runner",
      args: ["exec", "--only", "scrub"],
      cwd: root,
    });
  });

  it("passes the repository root first when asked", () => {
    /** When a remote runner needs the checkout path and the flag never arrives, it syncs the wrong tree. */
    expect(remoteDelegation({ ERIS_CI_REMOTE_CMD: "runner", ERIS_CI_REMOTE_REPO_ARG: "1" }, ["--skip", "scrub"], root)?.args).toEqual([
      "--repo",
      root,
      "--skip",
      "scrub",
    ]);
  });

  it("stays local when unset, on the far side, or in CI", () => {
    /** When the far side or CI delegates again, the command re-invokes itself without end. */
    expect(remoteDelegation({}, [], root)).toBeNull();
    expect(remoteDelegation({ ERIS_CI_REMOTE_CMD: "  " }, [], root)).toBeNull();
    expect(remoteDelegation({ ERIS_CI_REMOTE_CMD: "r", ERIS_IN_REMOTE_POD: "1" }, [], root)).toBeNull();
    expect(remoteDelegation({ ERIS_CI_REMOTE_CMD: "r", GITHUB_ACTIONS: "true" }, [], root)).toBeNull();
  });
});

describe.skipIf(checkoutOnly("spawns the scripts from the checkout"))("the scripts as run", () => {
  it.each(["scripts/ci.ts", "scripts/ci-local.ts"])("%s rejects an unknown gate with exit 2 and names the gates", (script) => {
    /** When --only stops validating on either the authority or compatibility wrapper, a typo runs zero gates and reports green. */
    const r = Bun.spawnSync(["bun", join(REPO, script), "--only", "nope"], { cwd: REPO, env: { ...process.env, ERIS_CI_REMOTE_CMD: "" } });
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain("gates: bun, binary-oracle, ast-grep, shellcheck, scrub, npm-pack, gates");
  });

  it("lists all gates in order with --list", () => {
    /** When --list drifts from ALL_CI_GATES, callers inspecting available gates get a wrong list. */
    const r = Bun.spawnSync(["bun", join(REPO, "scripts/ci.ts"), "--list"], { cwd: REPO, env: { ...process.env, ERIS_CI_REMOTE_CMD: "" } });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString().trim().split("\n")).toEqual([...ALL_CI_GATES]);
  });

  it("exits with the offloaded command's status and runs it from the root", () => {
    /** When the hook swallows the remote status, a failed remote run reads as green. */
    const r = Bun.spawnSync(["bun", join(REPO, "scripts/ci.ts"), "--only", "scrub"], {
      cwd: REPO,
      env: { ...process.env, ERIS_CI_REMOTE_CMD: "bun -e process.exit(7)", ERIS_IN_REMOTE_POD: "", GITHUB_ACTIONS: "" },
    });
    expect(r.exitCode).toBe(7);
  });

  it("refuses to offload again from inside the far side", () => {
    /** When ERIS_IN_REMOTE_POD=1 is ignored, the offloaded run re-delegates; here it must reach the local arg parser instead. */
    const r = Bun.spawnSync(["bun", join(REPO, "scripts/ci.ts"), "--only", "nope"], {
      cwd: REPO,
      env: { ...process.env, ERIS_CI_REMOTE_CMD: "bun -e process.exit(7)", ERIS_IN_REMOTE_POD: "1" },
    });
    expect(r.exitCode).toBe(2);
  });
});
