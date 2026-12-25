/** Temporary: prints candidate baselines beside eris start-up CPU, to pick one from hosted samples. */
import { expect, it, setDefaultTimeout } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ERIS, REPO, sandbox } from "./helpers/blackbox";

setDefaultTimeout(120_000);

it("probe", async () => {
  const sb = sandbox("eris-probe-");
  writeFileSync(join(sb.dir, "bare.ts"), "console.log('bare');\n");
  const bare = join(sb.dir, "bare");
  const env = { PATH: process.env.PATH ?? "", HOME: sb.dir };
  Bun.spawnSync([process.execPath, "--no-env-file", "--config=/dev/null", "build", "--compile", join(sb.dir, "bare.ts"), "--outfile", bare], { cwd: sb.dir, env });
  const bun = [process.execPath, "--no-env-file", "--config=/dev/null"];
  const cases: Record<string, { argv: string[]; cwd: string }> = {
    bash: { argv: [ERIS, "completion", "bash"], cwd: sb.dir },
    version: { argv: [ERIS, "--version"], cwd: sb.dir },
    bareCompiled: { argv: [bare], cwd: sb.dir },
    bunE0: { argv: [...bun, "-e", "0"], cwd: sb.dir },
    bunLoop: { argv: [...bun, "-e", "let s=0;for(let i=0;i<4e6;i++)s+=Math.sqrt(i);"], cwd: sb.dir },
    bunEffect: { argv: [...bun, "-e", "import 'effect/Schema'"], cwd: REPO },
  };
  const xs: Record<string, number[]> = Object.fromEntries(Object.keys(cases).map((k) => [k, []]));
  const rs: Record<string, number[]> = Object.fromEntries(Object.keys(cases).map((k) => [k, []]));
  for (let i = 0; i < 15; i++)
    for (const [k, c] of Object.entries(cases)) {
      const p = Bun.spawn(c.argv, { cwd: c.cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      await Promise.all([new Response(p.stdout).text(), p.exited]);
      xs[k]!.push(Number(p.resourceUsage()!.cpuTime.total) / 1000);
      rs[k]!.push(p.resourceUsage()!.maxRSS);
    }
  const least = (a: number[]) => Math.round(Math.min(...a) * 10) / 10;
  process.stderr.write(`PROBE ${JSON.stringify(Object.fromEntries(Object.entries(xs).map(([k, v]) => [k, least(v)])))}\n`);
  process.stderr.write(`PROBERSS ${JSON.stringify(Object.fromEntries(Object.entries(rs).map(([k, v]) => [k, [Math.min(...v), Math.max(...v)]])))}\n`);
  sb.cleanup();
  expect(true).toBe(true);
});
