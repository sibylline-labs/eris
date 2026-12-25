/**
 * `eris gate parity`: ephemeral migration-time differential runner over real subprocesses.
 *
 * Verifies deterministic JSON structural diffing (order-independent object keys), text and
 * collapsible-delimiter diffing, `identical` vs `redesign` exit semantics, `--normalize`,
 * `--input-mode arg`, `--output json`, bearer env scrubbing, fail-closed runner/corpus errors,
 * ready-to-record artifact round-tripping into `shapeGap`, and execution through the real CLI
 * entrypoint (and compiled binary under `ERIS_BIN`).
 */

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gateHandler } from "../plugins/gate/gate";
import type { GateDefaults } from "../plugins/gate/index";
import { type ParityReport, splitCommand } from "../plugins/gate/parity";
import { PARITY, shapeGap } from "../plugins/gate/shape";
import { CliExit } from "../src/cli/plugin";
import { sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const BUN = process.execPath;

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function workdir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "eris-gate-parity-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeScript(dir: string, name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, body, "utf8");
  return path;
}

function writeCorpus(dir: string, lines: readonly string[], name = "corpus.jsonl"): string {
  const path = join(dir, name);
  writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
  return path;
}

async function runParityVerb(
  cwd: string,
  args: string[],
  opts: { format?: "text" | "json"; env?: Record<string, string | undefined>; defaults?: GateDefaults } = {},
): Promise<{ rc: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  let rc: number;
  try {
    rc = await gateHandler(opts.defaults ?? {}, { cwd, home: cwd })(["parity", ...args], {
      erisDir: REPO,
      env: { PATH: process.env.PATH, HOME: cwd, ...(opts.env ?? {}) },
      format: opts.format ?? "text",
      stdout: { write: (s: string) => ((stdout += s), true) },
      stderr: { write: (s: string) => ((stderr += s), true) },
    });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr };
}

describe("splitCommand", () => {
  // admits: algorithmic: quote-aware argv tokenization avoids shell injection while preserving quoted flags and refusing unclosed quotes; no compiler type checks string parsing rules.
  it("tokenizes POSIX quotes and escapes and refuses blank or unclosed commands", () => {
    expect(splitCommand(`bun -e "console.log(\\"hi\\")" 'two words'`, "--old")).toEqual({
      ok: true,
      argv: ["bun", "-e", 'console.log("hi")', "two words"],
    });
    expect(splitCommand("cmd arg\\ with\\ spaces ''", "--old")).toEqual({
      ok: true,
      argv: ["cmd", "arg with spaces", ""],
    });
    expect(splitCommand("   ", "--old")).toEqual({ ok: false, reason: "--old: command is blank" });
    expect(splitCommand("bun -e 'unclosed", "--new")).toEqual({ ok: false, reason: "--new: unclosed single quote" });
    expect(splitCommand('bun -e "unclosed', "--new")).toEqual({ ok: false, reason: "--new: unclosed double quote" });
  });
});

describe("eris gate parity", () => {
  // admits: boundary-io: exercises real subprocess stdin/stdout execution, JSON structural comparison across reordered keys, and markdown artifact generation round-tripped through shapeGap.
  it("matches identical JSON outputs despite key reordering and writes a ready-to-record parity artifact", async () => {
    const dir = workdir();
    const oldScript = writeScript(
      dir,
      "old.ts",
      'const raw = (await Bun.stdin.text()).trim(); const d = JSON.parse(raw); console.log(JSON.stringify({ id: d.id, name: d.name, tags: d.tags }));\n',
    );
    const newScript = writeScript(
      dir,
      "new.ts",
      'const raw = (await Bun.stdin.text()).trim(); const d = JSON.parse(raw); console.log(JSON.stringify({ tags: d.tags, name: d.name, id: d.id }));\n',
    );
    const corpus = writeCorpus(dir, [
      '{"id":1,"name":"alpha","tags":["x","y"]}',
      '{"id":2,"name":"beta","tags":[]}',
      '{"id":3,"name":"gamma","tags":["z"]}',
    ]);
    const outPath = join(dir, "reports", "parity.md");

    const r = await runParityVerb(dir, [
      "--old",
      `${BUN} ${oldScript}`,
      "--new",
      `${BUN} ${newScript}`,
      "--corpus",
      corpus,
      "--mode",
      "identical",
      "--out",
      outPath,
    ]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toBe("parity\tpass\tmode=identical\tcorpus=3\tmatched=3\tdiffs=0\n");
    expect(r.stderr).toContain("wrote parity artifact:");

    const artifactBytes = readFileSync(outPath);
    const md = artifactBytes.toString("utf8");
    expect(md).toContain("- mode: identical");
    expect(md).toContain("- diff: 0 (3/3 matched)");
    expect(md).toContain("- waived: none");
    expect(
      shapeGap(PARITY, ["tests-transferred: 3 ported to tests/new.test.ts", "e2e: ran replacement CLI on sample corpus; observed identical JSON"], artifactBytes),
    ).toBeNull();
  });

  // admits: boundary-io: pins real subprocess mismatch detection in identical mode (JSON field drift and dropped +++ collapsible delimiters), exit 3 gate-parity-diff, and fail-closed shape rejection of the emitted mismatch artifact.
  it("exits 3 on identical mismatch for JSON structural drift and dropped +++ delimiters while writing the diff artifact", async () => {
    const dir = workdir();
    const oldJson = writeScript(
      dir,
      "old-json.ts",
      'const d = JSON.parse((await Bun.stdin.text()).trim()); console.log(JSON.stringify({ header: "v1", count: d.n }));\n',
    );
    const newJson = writeScript(
      dir,
      "new-json.ts",
      'const d = JSON.parse((await Bun.stdin.text()).trim()); console.log(JSON.stringify({ count: d.n === 2 ? 99 : d.n }));\n',
    );
    const jsonCorpus = writeCorpus(dir, ['{"n":1}', '{"n":2}'], "json.jsonl");
    const jsonOut = join(dir, "json-diff.md");

    const j = await runParityVerb(dir, [
      "--old",
      `${BUN} ${oldJson}`,
      "--new",
      `${BUN} ${newJson}`,
      "--corpus",
      jsonCorpus,
      "--mode",
      "identical",
      "--out",
      jsonOut,
    ]);
    expect(j.rc).toBe(3);
    expect(j.stderr).toContain("slug: gate-parity-diff");
    expect(j.stdout).toContain("parity\tdiff\tmode=identical\tcorpus=2\tmatched=0\tdiffs=2\n");
    expect(j.stdout).toContain("$.header");
    expect(j.stdout).toContain("$.count");
    const jsonArtifact = readFileSync(jsonOut);
    expect(jsonArtifact.toString("utf8")).toContain("removed `$.header`");
    // Even if someone passes `--evidence "diff: 0"`, the artifact's non-zero diff fails closed in identical mode.
    expect(
      shapeGap(
        PARITY,
        ["diff: 0", "waived: none", "tests-transferred: 1 ported", "e2e: ran"],
        jsonArtifact,
      ),
    ).toContain("'diff:' must be 0 or none in identical mode");

    // Text/delimiter diff catches dropped collapsible `+++` wrapper.
    const oldText = writeScript(
      dir,
      "old-text.ts",
      'const line = (await Bun.stdin.text()).trim(); console.log(`+++\\n## Receipt\\n${line}\\n+++`);\n',
    );
    const newText = writeScript(
      dir,
      "new-text.ts",
      'const line = (await Bun.stdin.text()).trim(); console.log(`## Receipt\\n${line}`);\n',
    );
    const textCorpus = writeCorpus(dir, ["gate=final-gates verdict=PASS"], "text.jsonl");
    const textOut = join(dir, "text-diff.md");

    const t = await runParityVerb(dir, [
      "--old",
      `${BUN} ${oldText}`,
      "--new",
      `${BUN} ${newText}`,
      "--corpus",
      textCorpus,
      "--mode",
      "identical",
      "--out",
      textOut,
    ]);
    expect(t.rc).toBe(3);
    expect(t.stderr).toContain("slug: gate-parity-diff");
    expect(t.stdout).toContain('removed delimiter/header "+++"');
    expect(readFileSync(textOut, "utf8")).toContain("delimiter: removed delimiter/header");
  });

  // admits: boundary-io: verifies redesign mode exit 0 with diff artifact + cited waiver round-trip, --normalize pipeline stripping transient noise, --input-mode arg, --output json contract, and bearer env scrubbing.
  it("supports redesign mode, --normalize, --input-mode arg, --output json, and scrubs bearer env from child commands", async () => {
    const dir = workdir();
    const oldCmd = writeScript(
      dir,
      "old-redesign.ts",
      'const arg = process.argv[2] ?? (await Bun.stdin.text()).trim(); const leaked = process.env.ERIS_YAKS_TOKEN ?? "absent"; console.log(JSON.stringify({ input: arg, ts: "2026-01-01", leaked, legacy: true }));\n',
    );
    const newCmd = writeScript(
      dir,
      "new-redesign.ts",
      'const arg = process.argv[2] ?? (await Bun.stdin.text()).trim(); const leaked = process.env.ERIS_YAKS_TOKEN ?? "absent"; console.log(JSON.stringify({ input: arg, ts: "2026-12-19", leaked }));\n',
    );
    const normCmd = writeScript(
      dir,
      "norm.ts",
      'const obj = JSON.parse((await Bun.stdin.text()).trim()); delete obj.ts; console.log(JSON.stringify(obj));\n',
    );
    const corpus = writeCorpus(dir, ["item-1", "item-2"], "items.jsonl");
    const outPath = join(dir, "redesign.md");

    const r = await runParityVerb(
      dir,
      [
        "--old",
        `${BUN} ${oldCmd}`,
        "--new",
        `${BUN} ${newCmd}`,
        "--normalize",
        `${BUN} ${normCmd}`,
        "--corpus",
        corpus,
        "--mode",
        "redesign",
        "--input-mode",
        "arg",
        "--out",
        outPath,
      ],
      { format: "json", env: { ERIS_YAKS_TOKEN: "sib_" + "fake_token_value_for_scrub_check" } },
    );
    expect(r.rc).toBe(0);
    const parsed = JSON.parse(r.stdout) as ParityReport;
    expect(parsed).toMatchObject({ mode: "redesign", total: 2, matched: 0, diffs: 2, status: "diff", inputMode: "arg" });
    // `--normalize` stripped `ts`, leaving only `$.legacy` removed (and `leaked` stayed "absent" on both sides).
    expect(parsed.records[0]!.deltas).toEqual([{ kind: "removed", path: "$.legacy", oldValue: "true" }]);

    const artifactBytes = readFileSync(outPath);
    // Redesign diff artifact carries no placeholder waived/tests-transferred/e2e lines and fails closed until supplied.
    const bareGap = shapeGap(PARITY, [], artifactBytes);
    expect(bareGap).toContain("no 'waived:' line");
    expect(bareGap).toContain("no 'tests-transferred:' line");
    expect(bareGap).toContain("no 'e2e:' line");
    expect(
      shapeGap(
        PARITY,
        ["waived: $.legacy removed -> ABC-123", "tests-transferred: 1 superseded", "e2e: verified output on live fixture"],
        artifactBytes,
      ),
    ).toBeNull();
  });

  // admits: boundary-io: broken --old/--new commands (including both crashing with empty stdout), missing binaries, and empty corpora must fail closed at exit 3 rather than matching empty output.
  it("fails closed on runner errors, missing binaries, empty corpus, and runs through the real eris entrypoint", async () => {
    const dir = workdir();
    const failScript = writeScript(dir, "fail.ts", "console.error('boom'); process.exit(2);\n");
    const okScript = writeScript(dir, "ok.ts", "console.log((await Bun.stdin.text()).trim());\n");
    const corpus = writeCorpus(dir, ["hello"], "one.jsonl");
    const emptyCorpus = writeCorpus(dir, ["", "   "], "empty.jsonl");

    // Both commands crash with empty stdout: must fail closed, never compare "" === "".
    const bothCrash = await runParityVerb(dir, [
      "--old",
      `${BUN} ${failScript}`,
      "--new",
      `${BUN} ${failScript}`,
      "--corpus",
      corpus,
      "--mode",
      "identical",
    ]);
    expect(bothCrash.rc).toBe(3);
    expect(bothCrash.stderr).toContain("slug: gate-parity-runner-failed");
    expect(bothCrash.stderr).toContain("exited with status 2");

    const missingBin = await runParityVerb(dir, [
      "--old",
      `${BUN} ${okScript}`,
      "--new",
      "nonexistent-parity-cmd-xyz",
      "--corpus",
      corpus,
      "--mode",
      "identical",
    ]);
    expect(missingBin.rc).toBe(3);
    expect(missingBin.stderr).toContain("slug: gate-parity-runner-failed");
    expect(missingBin.stderr).toContain("spawn failed");

    const empty = await runParityVerb(dir, [
      "--old",
      `${BUN} ${okScript}`,
      "--new",
      `${BUN} ${okScript}`,
      "--corpus",
      emptyCorpus,
      "--mode",
      "identical",
    ]);
    expect(empty.rc).toBe(3);
    expect(empty.stderr).toContain("slug: gate-parity-corpus-invalid");

    // End-to-end through the real CLI entrypoint (and compiled binary under ERIS_BIN).
    const sb = sandbox("eris-parity-bb-");
    cleanups.push(() => sb.cleanup());
    const bb = await sb.run(
      ["gate", "parity", "--old", `${BUN} ${okScript}`, "--new", `${BUN} ${okScript}`, "--corpus", corpus, "--mode", "identical"],
      { cwd: dir },
    );
    expect({ status: bb.status, stdout: bb.stdout }).toEqual({
      status: 0,
      stdout: "parity\tpass\tmode=identical\tcorpus=1\tmatched=1\tdiffs=0\n",
    });
  });
});
