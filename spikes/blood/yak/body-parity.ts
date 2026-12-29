/**
 * Runs every fixture case through both binaries and compares stdout, stderr, the exit code and the
 * POST bodies the gateway recorded, byte for byte once the fields named in `mask` are masked.
 *
 *   bun spikes/blood/yak/body-parity.ts <oracle> <blood> [--only <text>]
 */

import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Case, setup } from "./fixture";

const root = resolve(import.meta.dir, "../../..");
const words = process.argv.slice(2);
const onlyAt = words.indexOf("--only");
const only = onlyAt === -1 ? "" : words.splice(onlyAt, 2)[1]!;
const oracle = resolve(words[0] ?? join(root, "dist/eris-darwin-arm64"));
const port = resolve(words[1] ?? join(root, "data/scratch/bin/yak"));
const dir = join(root, "data/scratch/yak-parity");
/** Masked in the body: this process's pid, which no two runs share. `ppid` is this script for both, so it is compared. */
const mask = (body: string): string => body.replace(/"pid":\d+/g, '"pid":0');
/** Masked on stderr: the first `docs:` line (each install names its own root) and a failed connection's wording. */
const maskErr = (s: string): string => s.replace(/^docs: (?!https:).*$/m, "docs: <local>").replace(/(cannot reach yaks endpoint at \S+): .*/g, "$1: <why>");

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
  bodies: string[];
}

const fixture = await setup(dir);
async function runCase(bin: string, c: Case): Promise<Ran> {
  fixture.bodies();
  const p = Bun.spawn([bin, ...c.argv], { cwd: c.cwd, env: c.env, stdin: c.stdin === undefined ? "ignore" : new Blob([c.stdin]), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr: maskErr(stderr), bodies: fixture.bodies().map(mask) };
}

function firstDifference(a: string, b: string): string {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const from = Math.max(0, i - 60);
  return `at ${i}\n    ts    ${JSON.stringify(a.slice(from, i + 160))}\n    blood ${JSON.stringify(b.slice(from, i + 160))}`;
}

let failed = 0;
let bodies = 0;
const cases = fixture.cases.filter((c) => c.name.includes(only));
for (const c of cases) {
  const a = await runCase(oracle, c);
  const b = await runCase(port, c);
  bodies += a.bodies.length;
  const wrong: string[] = [];
  if (a.code !== b.code) wrong.push(`exit: ts ${a.code}, blood ${b.code}`);
  if (a.stdout !== b.stdout) wrong.push(`stdout ${firstDifference(a.stdout, b.stdout)}`);
  if (a.stderr !== b.stderr) wrong.push(`stderr ${firstDifference(a.stderr, b.stderr)}`);
  if (a.bodies.length !== b.bodies.length) wrong.push(`POSTs: ts ${a.bodies.length}, blood ${b.bodies.length}`);
  else a.bodies.forEach((x, i) => x !== b.bodies[i] && wrong.push(`body ${firstDifference(x, b.bodies[i]!)}`));
  if (wrong.length > 0) failed++;
  if (wrong.length > 0) console.log(`FAIL ${c.name}\n  ${wrong.join("\n  ")}`);
}

// The first run on a machine mints ~/.eris/device-id; each binary gets a HOME that has none.
if (only === "") {
  const home = join(dir, "home");
  const id = join(home, ".eris/device-id");
  for (const [name, bin] of [["ts", oracle], ["blood", port]] as const) {
    rmSync(id);
    const ran = await runCase(bin, fixture.cases.find((c) => c.name === "suggest")!);
    const minted = existsSync(id) ? readFileSync(id, "utf8") : "";
    const sent = JSON.parse(ran.bodies[0] ?? "{}").device_id;
    const good = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\n$/.test(minted) && sent === minted.trim() && (statSync(id).mode & 0o777) === 0o600;
    if (!good) failed++;
    if (!good) console.log(`FAIL mint-device-id (${name}): ${JSON.stringify(minted)}, sent ${sent}`);
  }
}
await fixture.stop();
console.log(`${cases.length} cases, ${bodies} request bodies compared, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
