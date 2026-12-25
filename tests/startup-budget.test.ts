/**
 * What a shell start pays: `eris completion bash|zsh` runs from a shell's rc file, and `eris --version`
 * from prompts and setup scripts, so each is held to a multiple of a bare bun process's start-up.
 *
 * The gate is the child's CPU time, the least of several runs: wall time on a loaded CI runner measures
 * the neighbours. A fixed millisecond limit measures the runner as much as eris (the same commit reads
 * 32 ms on one hosted runner and 53 ms on another), so the limit is relative: each eris run alternates
 * with a bare `bun -e 0` run in the same job, and eris must stay under `RATIO` times the baseline's
 * least. Both are printed.
 */

import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { binaryOnly, ERIS, type Sandbox, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

/** The most a start may cost, as a multiple of a bare bun process's CPU time measured beside it. */
const RATIO = 4;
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
  ])(`eris %p spends under ${RATIO}x a bare bun start's CPU`, async (argv, marker) => {
    /** When start-up loads a package only a handler needs, every new shell waits for it: observed as the process's own CPU time, against a bare bun process timed alternately. */
    const cpu: number[] = [];
    const base: number[] = [];
    const wall: number[] = [];
    const env = { PATH: process.env.PATH ?? "", HOME: sb.dir };
    const time = async (argv: string[]): Promise<{ out: string; status: number; cpu: number; wall: number }> => {
      const started = performance.now();
      const p = Bun.spawn(argv, { cwd: sb.dir, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const [out, status] = await Promise.all([new Response(p.stdout).text(), p.exited]);
      return { out, status, cpu: Number(p.resourceUsage()!.cpuTime.total) / 1000, wall: performance.now() - started };
    };
    for (let i = 0; i < RUNS; i++) {
      const b = await time([process.execPath, "--no-env-file", "--config=/dev/null", "-e", "0"]);
      expect(b.status).toBe(0);
      base.push(b.cpu);
      const r = await time([ERIS, ...argv]);
      wall.push(r.wall);
      cpu.push(r.cpu);
      expect({ status: r.status, printed: r.out.includes(marker) }).toEqual({ status: 0, printed: true });
    }
    const least = (xs: readonly number[]): number => Math.round(Math.min(...xs) * 10) / 10;
    process.stderr.write(`eris ${argv.join(" ")}: cpu ${least(cpu)} ms, wall ${least(wall)} ms, bare bun cpu ${least(base)} ms, ratio ${(least(cpu) / least(base)).toFixed(2)} (least of ${RUNS}, limit ${RATIO}x)\n`);
    expect(least(cpu)).toBeLessThan(RATIO * least(base));
  });
});
