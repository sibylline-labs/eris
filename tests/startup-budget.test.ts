/**
 * What a shell start pays: `eris completion bash|zsh` runs from a shell's rc file, and `eris --version`
 * from prompts and setup scripts, so each is held to a multiple of a bare compiled program's start-up.
 *
 * The gate is the child's CPU time, the least of several runs: wall time on a loaded CI runner measures
 * the neighbours. A fixed millisecond limit measures the runner as much as eris (the same commit reads
 * 32 ms on one hosted runner and 53 ms on another), so the limit is relative: each eris run alternates
 * with a run of a compiled one-line program in the same job, and eris must stay under `RATIO` times the baseline's
 * least. Both are printed.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { binaryOnly, ERIS, type Sandbox, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

/** The most a start may cost, as a multiple of a bare compiled program's CPU time measured beside it. */
const RATIO = 4;
const RUNS = 15;

let sb: Sandbox;
let bare: string;
beforeAll(() => {
  sb = sandbox("eris-startup-");
  // The same standalone-executable start eris pays (self-read, embedded bundle, runtime init) with nothing of eris in it. A plain `bun -e 0` starts a lighter path: 4 ms against eris's 20 on a hosted runner.
  writeFileSync(join(sb.dir, "bare.ts"), "console.log('bare');\n");
  bare = join(sb.dir, "bare");
  const built = Bun.spawnSync([process.execPath, "--no-env-file", "--config=/dev/null", "build", "--compile", join(sb.dir, "bare.ts"), "--outfile", bare], { cwd: sb.dir, env: { PATH: process.env.PATH ?? "", HOME: sb.dir } });
  expect({ status: built.exitCode, err: built.stderr.toString() }).toEqual({ status: 0, err: expect.any(String) });
});
afterAll(() => sb.cleanup());

describe.skipIf(binaryOnly("a shell start runs the binary; the checkout's shim also transpiles"))("what a shell start costs", () => {
  // admits: boundary-io: an eager import of Hera or Effect from a manifest or the SDK slows every shell start, and only the running binary shows it.
  it.each([
    [["--version"], "eris "],
    [["completion", "bash"], "complete "],
    [["completion", "zsh"], "compdef"],
  ])(`eris %p spends under ${RATIO}x a bare compiled start's CPU`, async (argv, marker) => {
    /** When start-up loads a package only a handler needs, every new shell waits for it: observed as the process's own CPU time, against a bare compiled program timed alternately. */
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
      const b = await time([bare]);
      expect(b.status).toBe(0);
      base.push(b.cpu);
      const r = await time([ERIS, ...argv]);
      wall.push(r.wall);
      cpu.push(r.cpu);
      expect({ status: r.status, printed: r.out.includes(marker) }).toEqual({ status: 0, printed: true });
    }
    const least = (xs: readonly number[]): number => Math.round(Math.min(...xs) * 10) / 10;
    process.stderr.write(`eris ${argv.join(" ")}: cpu ${least(cpu)} ms, wall ${least(wall)} ms, bare cpu ${least(base)} ms, ratio ${(least(cpu) / least(base)).toFixed(2)} (least of ${RUNS}, limit ${RATIO}x)\n`);
    expect(least(cpu)).toBeLessThan(RATIO * least(base));
  });
});
