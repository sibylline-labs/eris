/**
 * Parity, then an interleaved benchmark, of the TypeScript eris against the Blood ports.
 *   bun spikes/blood/bench/bench.ts [--runs N] [--parity] <pkg>...
 * Every contender runs the same argv, env, cwd and stdin; the order rotates each round, so drift in machine load
 * falls on all of them. `floor` is /usr/bin/true: what spawning anything costs here;
 * `aot-hello` is an AOT-compiled console.log, the least any Bun program can cost.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const W = resolve(import.meta.dir, "../../..");
const argv = process.argv.slice(2);
const runs = argv.includes("--runs") ? Number(argv[argv.indexOf("--runs") + 1]) : 60;
/** Run each bench case once on an executable built to record its start; the profiles go to data/scratch/order/. */
const record = argv.includes("--record");
const parityOnly = argv.includes("--parity");
const pkgs = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--runs");

interface Case { name: string; argv: string[]; env: Record<string, string>; cwd: string; stdin?: string; bench?: boolean }
interface Ran { code: number; out: string; err: string; ms: number; cpuMs: number; rssMb: number }

const BIN = join(W, "data/scratch/bin");
const TS = [join(W, `dist/eris-${process.platform}-${process.arch}`)];
const present = (all: Record<string, string[]>) => Object.fromEntries(Object.entries(all).filter(([, c]) => existsSync(c[0]!)));
const contenders = (pkg: string): Record<string, string[]> => present({
  "ts-source": [join(W, "eris")],
  "bun1.4-jit": TS,
  "bun1.5-jit": [join(BIN, "ts15-jit")],
  "bun1.5-aot": [join(BIN, "ts15-aot")],
  "bun1.5-aot-pgo": [join(BIN, "ts15-aot-pgo")],
  "bun1.5-aot-lean": [join(BIN, `ts15-aot-lean-${pkg}`)],
  blood: [join(BIN, pkg)],
  "aot-hello": [join(BIN, "floor")],
  floor: ["/usr/bin/true"],
});

async function run(cmd: string[], c: Case): Promise<Ran> {
  const env = { PATH: process.env.PATH!, TMPDIR: process.env.TMPDIR ?? "/tmp", NO_COLOR: "1", ERIS_CACHE_DIR: join(W, "data/scratch/oracle-cache"), ERIS_DIR: "/r", ...c.env };
  const t = performance.now();
  const p = Bun.spawn([...cmd, ...c.argv], { cwd: c.cwd, env, stdin: c.stdin === undefined ? "ignore" : new Blob([c.stdin]), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  const ms = performance.now() - t;
  const u = p.resourceUsage()!;
  return { code, out, err, ms, cpuMs: Number(u.cpuTime.total) / 1000, rssMb: u.maxRSS / (u.maxRSS < 1_000_000 ? 1024 : 1048576) };
}

/**
 * Peak memory, in its own pass. Linux charges a child the peak of whatever forked it, so a bun parent's own size
 * would hide every child's; GNU time is small enough not to.
 */
const GNU_TIME = process.platform === "linux" && existsSync("/usr/bin/time") ? "/usr/bin/time" : undefined;
async function peakMb(cmd: string[], c: Case): Promise<number> {
  if (process.platform !== "linux") return (await run(cmd, c)).rssMb;
  if (GNU_TIME === undefined) return Number.NaN;
  const out = join(W, "data/scratch/rss");
  await run([GNU_TIME, "-q", "-f", "%M", "-o", out, ...cmd], c);
  return Number((await Bun.file(out).text()).trim()) / 1024;
}

const q = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]!;
const errOf = (r: Ran) => r.err.split("\n").filter((l) => !l.startsWith("docs: /")).join("\n");

const results: object[] = [];
for (const pkg of pkgs) {
  const dir = join(W, "data/scratch/fixtures", pkg);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const { setup } = await import(join(W, "spikes/blood", pkg, "fixture.ts"));
  const fx: { cases: Case[]; stop(): Promise<void> } = await setup(dir);
  // Linux refuses any single argument or environment entry of 128 KiB or more, whichever program it is for.
  const tooLong = (c: Case) => process.platform === "linux" && [...c.argv, ...Object.entries(c.env).map((e) => e.join("="))].some((a) => Buffer.byteLength(a) >= 131_072);
  for (const c of fx.cases.filter(tooLong)) console.log(`SKIPPED ${pkg} / ${c.name}: an argument or variable over Linux's 128 KiB limit`);
  fx.cases = fx.cases.filter((c) => !tooLong(c));
  const who = contenders(pkg);
  if (record) {
    mkdirSync(join(W, "data/scratch/order"), { recursive: true });
    for (const [i, c] of fx.cases.filter((x) => x.bench).entries()) {
      const r = await run([join(BIN, "ts15-aot-record")], { ...c, env: { ...c.env, BUN_AOT_ORDER_OUT: join(W, "data/scratch/order", `${pkg}-${i}.order`) } });
      console.log(`recorded ${pkg} / ${c.name}: exit ${r.code}`);
    }
    await fx.stop();
    continue;
  }
  let same = 0;
  let aotSame = 0;
  for (const c of fx.cases) {
    const a = await run(TS, c);
    const b = who.blood === undefined ? a : await run(who.blood, c);
    const aot = await run(who["bun1.5-aot"]!, c);
    if (aot.code !== a.code || aot.out !== a.out || errOf(aot) !== errOf(a)) console.log(`AOT DIFFERS ${pkg} / ${c.name}: ${aot.code}\n${(aot.out + aot.err).slice(0, 400)}`);
    else aotSame++;
    const diff = [a.code !== b.code && `exit ${a.code} vs ${b.code}`, a.out !== b.out && "stdout", errOf(a) !== errOf(b) && "stderr"].filter(Boolean);
    if (diff.length === 0) same++;
    else console.log(`MISMATCH ${pkg} / ${c.name}: ${diff.join(", ")}\n--- ts\n${(a.out + a.err).slice(0, 500)}\n--- blood\n${(b.out + b.err).slice(0, 500)}`);
  }
  console.log(`${pkg}: parity blood ${same}/${fx.cases.length}, aot ${aotSame}/${fx.cases.length}`);
  if (!parityOnly) {
    for (const c of fx.cases.filter((x) => x.bench)) {
      const names = Object.keys(who);
      const got: Record<string, Ran[]> = Object.fromEntries(names.map((n) => [n, []]));
      const ref = await run(TS, c);
      const want = ref.code;
      if (who["bun1.5-aot-lean"] !== undefined && (await run(who["bun1.5-aot-lean"], c)).out !== ref.out) throw new Error(`${pkg}/${c.name}: the lean build's output differs`);
      for (let i = -3; i < runs; i++) {
        for (let k = 0; k < names.length; k++) {
          const n = names[(k + i + 3) % names.length]!;
          const r = await run(who[n]!, c);
          if (n !== "floor" && n !== "aot-hello" && r.code !== want) throw new Error(`${pkg}/${c.name}: ${n} exited ${r.code}\n${r.err}`);
          if (i >= 0) got[n]!.push(r);
        }
      }
      const peak: Record<string, number> = {};
      for (const n of names) peak[n] = q(await Array.fromAsync({ length: 5 }, () => peakMb(who[n]!, c)), 0.5);
      console.log(`\n${pkg} / ${c.name}  (n=${runs})`);
      for (const n of names) {
        const r = got[n]!;
        const row = { pkg, case: c.name, who: n, p50: q(r.map((x) => x.ms), 0.5), p95: q(r.map((x) => x.ms), 0.95), min: Math.min(...r.map((x) => x.ms)), cpu: q(r.map((x) => x.cpuMs), 0.5), rss: peak[n]! };
        results.push(row);
        console.log(`  ${n.padEnd(15)} p50 ${row.p50.toFixed(1).padStart(6)} ms  p95 ${row.p95.toFixed(1).padStart(6)}  min ${row.min.toFixed(1).padStart(6)}  cpu ${row.cpu.toFixed(1).padStart(6)} ms  rss ${row.rss.toFixed(0).padStart(4)} MB`);
      }
    }
  }
  await fx.stop();
}
if (results.length && process.env.GITHUB_STEP_SUMMARY) {
  const rows = results as { case: string; who: string; p50: number; p95: number; min: number; cpu: number; rss: number }[];
  const f = (n: number) => n.toFixed(1);
  const md = rows.map((r, i) => (rows[i - 1]?.case !== r.case ? `\n### ${r.case}\n\n| build | p50 ms | p95 ms | min ms | cpu ms | rss MB |\n|---|---|---|---|---|---|\n` : "") + `| ${r.who} | ${f(r.p50)} | ${f(r.p95)} | ${f(r.min)} | ${f(r.cpu)} | ${r.rss.toFixed(0)} |`).join("\n");
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`, { flag: "a" });
}
if (results.length) writeFileSync(join(W, "data/scratch/results.json"), JSON.stringify(results, null, 1));
process.exit(0);
