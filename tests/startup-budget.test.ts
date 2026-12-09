/**
 * What a shell start pays: `eris completion bash|zsh` runs from a shell's rc file, and `eris --version`
 * from prompts and setup scripts, so each is held under a budget on the compiled binary.
 *
 * The gate is the child's CPU time, the least of several runs: wall time on a loaded CI runner measures
 * the neighbours. Both are printed.
 */

import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { binaryOnly, ERIS, type Sandbox, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const BUDGET_MS = 50;
const RUNS = 15;

let sb: Sandbox;
beforeAll(() => {
  sb = sandbox("eris-startup-");
});
afterAll(() => sb.cleanup());

describe.skipIf(binaryOnly("a shell start runs the binary; the checkout's shim also transpiles"))("what a shell start costs", () => {
  // admits: boundary-io: an eager import of Hera or Effect from a manifest or the SDK slows every shell start, and only the running binary shows it.
  it.each([
    [["--version"], "eris "],
    [["completion", "bash"], "complete "],
    [["completion", "zsh"], "compdef"],
  ])(`eris %p spends under ${BUDGET_MS} ms of CPU`, async (argv, marker) => {
    /** When start-up loads a package only a handler needs, every new shell waits for it: observed as the process's own CPU time. */
    const cpu: number[] = [];
    const wall: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const started = performance.now();
      const p = Bun.spawn([ERIS, ...argv], { cwd: sb.dir, env: { PATH: process.env.PATH ?? "", HOME: sb.dir }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const [out, status] = await Promise.all([new Response(p.stdout).text(), p.exited]);
      wall.push(performance.now() - started);
      cpu.push(Number(p.resourceUsage()!.cpuTime.total) / 1000);
      expect({ status, printed: out.includes(marker) }).toEqual({ status: 0, printed: true });
    }
    const least = (xs: readonly number[]): number => Math.round(Math.min(...xs) * 10) / 10;
    process.stderr.write(`eris ${argv.join(" ")}: cpu ${least(cpu)} ms, wall ${least(wall)} ms (least of ${RUNS})\n`);
    expect(least(cpu)).toBeLessThan(BUDGET_MS);
  });
});
