/**
 * bun spikes/blood/gate/parity.ts <oracle> <port> [name-regex]: every fixture case on both binaries, comparing
 * stdout, exit code, stderr (the first `docs:` line masked), the git argv log in order, the requests, and each POST body.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { type Case, setup } from "./fixture";

const [oracle, port, pat = ""] = process.argv.slice(2) as [string, string, string?];
const W = resolve(import.meta.dir, "../../..");
const dir = join(W, "data/scratch/gate-parity");
rmSync(dir, { recursive: true, force: true });
process.env.ERIS_CACHE_DIR ??= join(W, "data/scratch/oracle-cache");
const fx = await setup(dir);
const shim = join(dir, "shim");
mkdirSync(shim, { recursive: true });
const log = join(dir, "git.log");
writeFileSync(join(shim, "git"), `#!/bin/sh\n{ printf '%s' "\${GIT_OPTIONAL_LOCKS:+[nolock] }\${ERIS_YAKS_TOKEN:+[token!] }"; for a in "$@"; do printf '%s|' "$a"; done; printf '\\n'; } >> ${log}\nexec ${Bun.which("git")} "$@"\n`);
chmodSync(join(shim, "git"), 0o755);

/** A POST body as sent, but for its v4 comment id, its clock and the gzip copy, which is unpacked. */
const normal = (body: string) =>
  body
    .replace(/^\{"comment_id":"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"/, '{"comment_id":"<uuid4>"')
    .replace(/"recorded_at":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"\},"prose":""\}$/, '"recorded_at":"<now>"},"prose":""}')
    .replace(/"copy":\{"encoding":"gzip\+base64","content":"([^"]*)"/, (_, c: string) => `"copy":{"encoding":"gzip+base64","content":"${gunzipSync(Buffer.from(c, "base64")).toString("base64")}"`);
const run = async (bin: string, c: Case) => {
  rmSync(log, { force: true });
  fx.posts.length = 0;
  fx.requests.length = 0;
  const p = Bun.spawn([bin, ...c.argv], { cwd: c.cwd, env: { ...c.env, PATH: `${shim}:${c.env.PATH}` }, stdin: c.stdin === undefined ? "ignore" : new Blob([c.stdin]), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  let masked = false;
  const stderr = err.split("\n").map((l) => (!masked && l.startsWith("docs: ") ? ((masked = true), "docs: <local>") : l)).join("\n");
  return { out, code, stderr, git: existsSync(log) ? readFileSync(log, "utf8") : "", posts: fx.posts.map((x) => normal(x.body)), requests: [...fx.requests] };
};
let same = 0;
let ran = 0;
for (const c of fx.cases.filter((c) => new RegExp(pat).test(c.name))) {
  ran++;
  const a = await run(oracle, c);
  const b = await run(port, c);
  if (JSON.stringify(a) === JSON.stringify(b)) {
    same++;
    if (process.env.V !== undefined) console.log(`ok   ${c.name}  exit ${a.code}  git ${a.git.split("\n").length - 1}  ${a.out.split("\n")[0]}`);
    continue;
  }
  console.log(`DIFF ${c.name}`);
  for (const k of ["out", "code", "stderr", "git", "posts", "requests"] as const) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) console.log(`  ${k}\n    ts    ${JSON.stringify(a[k]).slice(0, 700)}\n    blood ${JSON.stringify(b[k]).slice(0, 700)}`);
}
console.log(`parity ${same}/${ran}`);
let refused = 0;
const un = fx.unported.filter((c) => new RegExp(pat).test(c.name));
for (const c of un) {
  const b = await run(port, c);
  if (b.code === 70 && b.out === "" && b.stderr.includes("slug: blood-port-unported")) refused++;
  else console.log(`NOT REFUSED ${c.name}: exit ${b.code} ${b.out.slice(0, 200)} ${b.stderr.slice(0, 300)}`);
}
console.log(`refused ${refused}/${un.length}`);
await fx.stop();
