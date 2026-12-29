/**
 * Runs the TypeScript scanner and redactor and the Blood port over one corpus and diffs them:
 *   bun spikes/blood/scan/parity.ts <scan binary> [rules|redact] [--fuzz N] [--seed N]
 *
 * The corpus: every string tests/outbound-scan.test.ts and tests/yak-redact.test.ts hand to the functions
 * (capture.ts), strings sampled from each vendored rule's own pattern and near misses of them, this repo's docs and
 * sources whole, and random joins of the fragments the redaction classes react to. Exits 1 on any difference.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { GITLEAKS_GLOBAL_ALLOW, GITLEAKS_RULES } from "../../../packages/outbound-scan/src/gitleaks-rules";
import { REDACTION_CLASSES, redact } from "../../../packages/outbound-scan/src/redact";
import { secretRules } from "../../../packages/outbound-scan/src/scan";

const root = `${import.meta.dir}/../../..`;
const args = process.argv.slice(2);
const opt = (name: string, fallback: number): number => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : Number(args.splice(i, 2)[1]);
};
const fuzz = opt("--fuzz", 20_000);
let seed = opt("--seed", 1);
const [bin, only] = args;
if (bin === undefined) throw new Error("usage: parity.ts <scan binary> [rules|redact] [--fuzz N] [--seed N]");

const rnd = (n: number): number => {
  seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0;
  let t = Math.imul(seed ^ (seed >>> 13), 0x297a2d39);
  t ^= t >>> 16;
  return (t >>> 0) % n;
};
const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)]!;
const run = (alphabet: string, n: number): string => Array.from({ length: n }, () => alphabet[rnd(alphabet.length)]).join("");

/** A string the pattern probably matches. Only the sampler reads the syntax loosely: JavaScript's own RegExp is the judge. */
function sample(source: string, icase: boolean): string {
  let i = 0;
  const all = Array.from({ length: 95 }, (_, k) => String.fromCharCode(32 + k));
  const atomClass = (): string => {
    const from = i++;
    if (source[i] === "^") i++;
    if (source[i] === "]") i++;
    while (source[i] !== "]") i += source[i] === "\\" ? 2 : 1;
    i++;
    const re = new RegExp(source.slice(from, i), icase ? "i" : "");
    const fits = all.filter((c) => re.test(c));
    return fits.length > 0 ? pick(fits) : "\n";
  };
  const alternation = (): string => {
    const arms = [""];
    while (i < source.length && source[i] !== ")") {
      if (source[i] === "|") {
        i++;
        arms.push("");
        continue;
      }
      const start = i;
      const atom = (): string => {
        const c = source[i]!;
        if (c === "(") {
          i += /^\((\?(<\w+>|[a-z]*(-[a-z]+)?:))?/.exec(source.slice(i))![0].length;
          const s = alternation();
          i++;
          return s;
        }
        if (c === "[") return atomClass();
        if (c === "\\") {
          const e = source.slice(i, i + 2);
          i += 2;
          if (e === "\\x") return String.fromCharCode(Number.parseInt(source.slice(i, (i += 2)), 16));
          if (e === "\\b" || e === "\\B") return "";
          const re = new RegExp(e);
          return re.test("\n") && e !== "\\s" ? "\n" : e === "\\r" ? "\r" : e === "\\t" ? "\t" : pick(all.filter((x) => re.test(x)));
        }
        i++;
        return c === "^" || c === "$" ? "" : c === "." ? pick(all) : c;
      };
      let s = atom();
      const end = i;
      const q = /^(?:\{(\d+)(,?)(\d*)\}|([*+?]))\??/.exec(source.slice(i));
      if (q) {
        const lo = q[1] !== undefined ? Number(q[1]) : q[4] === "+" ? 1 : 0;
        const hi = q[1] === undefined ? (q[4] === "?" ? 1 : lo + 3) : q[2] === "" ? lo : q[3] === "" ? lo + 5 : Number(q[3]);
        const n = lo + rnd(Math.min(hi - lo, 40) + 1);
        const after = i + q[0].length;
        s = "";
        for (let k = 0; k < n; k++) {
          i = start;
          s += atom();
        }
        i = Math.max(end, after);
      }
      arms[arms.length - 1] += s;
    }
    return pick(arms);
  };
  return alternation();
}

function captured(): string[] {
  const dir = mkdtempSync(`${root}/data/scratch/capture-`);
  try {
    const p = Bun.spawnSync(["bun", "test", "--preload", "./spikes/blood/scan/capture.ts", "./tests/outbound-scan.test.ts", "./tests/yak-redact.test.ts"], { cwd: root, env: { ...process.env, CAPTURE_OUT: `${dir}/c.json` }, stderr: "pipe" });
    if (p.exitCode !== 0) throw new Error(`capture: ${p.stderr.toString().slice(-600)}`);
    return JSON.parse(readFileSync(`${dir}/c.json`, "utf8")) as string[];
  } finally {
    rmSync(dir, { recursive: true });
  }
}

function ruleSamples(): string[] {
  const out: string[] = [];
  for (const r of GITLEAKS_RULES) {
    for (let k = 0; k < 40; k++) {
      const s = sample(r.source, r.flags.includes("i"));
      const at = rnd(s.length + 1);
      out.push(pick([s, `we saw ${s} today`, `${r.keywords[0]} "${s}"`, `x${s}`, `${s}y`, `${s}\n${s}`]));
      out.push(pick([s.slice(0, at) + s.slice(at + 1), s.slice(0, at) + pick(["é", "\u2028", "\uFEFF", "K", "ſ", "😀", " ", "-"]) + s.slice(at), s.toUpperCase(), s.toLowerCase(), s.slice(0, -1)]));
    }
    // The allowlists: a text the rule matches, its secret or a stretch of it swapped for what an allowlist exempts.
    const own = r.allow?.regexes ?? [];
    for (let k = 0; k < (own.length > 0 ? 400 : 12); k++) {
      const s = sample(r.source, r.flags.includes("i"));
      const p = pick(own.length > 0 && rnd(4) > 0 ? own : GITLEAKS_GLOBAL_ALLOW.regexes);
      const exempt = rnd(12) === 0 ? pick(GITLEAKS_GLOBAL_ALLOW.stopwords) : sample(p.source, p.flags.includes("i"));
      const m = new RegExp(r.source, r.flags).exec(s);
      const secret = m?.slice(1).find(Boolean);
      const at = rnd(s.length + 1);
      out.push(secret !== undefined && rnd(2) === 0 ? s.replace(secret, () => exempt) : s.slice(0, at) + exempt + s.slice(rnd(2) === 0 ? at : Math.min(s.length, at + exempt.length)));
    }
  }
  for (let k = 0; k < 2000; k++) out.push(manifest());
  return out;
}

/** A Kubernetes manifest, whose rule is the one with an allowlist over the whole match. */
function manifest(): string {
  const value = (): string => pick(['""', "''", "|\n    " + run(B64, 24), run(B64, 24), "{{ .Values.x }}", `"${run(B64, 30)}"`, "short"]);
  const data = (): string => `data:\n${Array.from({ length: 1 + rnd(3) }, () => `  ${pick(["key", "tls.crt", "a_b"])}: ${value()}\n`).join("")}`;
  const kind = pick(["kind: Secret\n", 'kind: "Secret"\n', "kind: ConfigMap\n"]);
  return pick([kind + pick(["", "---\n", "metadata:\n  name: x\n"]) + data(), data() + pick(["", "---\n", "\n"]) + kind]);
}

function files(): string[] {
  const out: string[] = [];
  for (const dir of ["docs", "docs/dev", "packages/outbound-scan/src", "src/cli", "plugins/yak", "plugins/socrates", "tests"]) {
    for (const f of readdirSync(`${root}/${dir}`, { withFileTypes: true })) if (f.isFile() && /\.(md|ts)$/.test(f.name)) out.push(readFileSync(`${root}/${dir}/${f.name}`, "utf8"));
  }
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
const ULID = "01HZXK3M5N7P9Q2R4S6T8V0WXY";
function fragment(): string {
  const n = rnd(34);
  if (n < 5) return pick(["token", "SECRET_KEY", "auth", "Authorization", "Proxy-Authorization", "session", "seed", "x-api-key", "PASSWORD", "cookie", "authorized", "private_key", "aws_secret_access_key", "a".repeat(rnd(70)) + "TOKEN", "TOKEN" + "b".repeat(rnd(70))]);
  if (n < 10) return pick([":", "=", ": ", " = ", " :\t", ":\u00A0", "\n:\n"]);
  if (n < 13) return pick(['"', "'", '"', "'", '\\"', "\\"]);
  if (n < 16) return pick(["`", "``", "`", "```", "\n\n", "\n \n", "\r\n"]);
  if (n < 19) return pick([" ", " ", "\n", ",", "}", "]", ".", ";", "/", "@", ")", "\u2028", "\uFEFF"]);
  if (n < 21) return `«redacted:${pick([...REDACTION_CLASSES, "x", "A"])}${pick(["»", "»", "»", "", "»\uFDD0", "\uFDD3"])}`;
  switch (n) {
    case 21: return `eyJ${run(B64, 5 + rnd(20))}.${run(B64, 5 + rnd(20))}.${run(B64, 5 + rnd(20))}`;
    case 22: return `${pick(["sib", "oly", "mnd", "obl", "sor", "soc", "dat"])}_${ULID}_${run(B64, 42 + rnd(3))}`;
    case 23: return `${pick(["mct_", "sibdc_BCDFGHJK_"])}${run(B64, 43)}`;
    case 24: return `${pick(["AKIA", "ASIA"])}${run("ABCDEFGH0123", 15 + rnd(4))}`;
    case 25: return `gh${pick([..."pousr"])}_${run("abcXYZ019", pick([35, 36, 40, 255, 256, 300]))}`;
    case 26: return `xox${pick([..."baprs"])}-${run("abc019-", pick([9, 10, 30, 128, 129, 200]))}`;
    case 27: return `AIza${run(B64, 34 + rnd(4))}`;
    case 28: return `${pick(["", "ri", "x "])}sk-${pick(["", "ant-", "proj-"])}${run(B64, pick([19, 20, 50, 120, 121, 160]))}`;
    case 29: return `Authorization: ${pick(["Bearer", "Basic", "bearer", "Token", "sk_x", "AWS4-HMAC-SHA256"])} ${pick(["", run(B64, 1 + rnd(40)), "«redacted:jwt»"])}`;
    case 30: return `${pick(["postgres", "https", "x+y"])}://${pick(["u", ""])}:${pick(["p", "hunter2", "a/b", "«redacted:jwt»", "x".repeat(260)])}@${pick(["db", "h.example/x", "h`."])}`;
    case 31: return `"private_key": "${pick(["", "abc\\ndef", "«redacted:gcp-private-key»", "-----BEGIN PRIVATE KEY-----x-----END PRIVATE KEY-----"])}"`;
    case 32: return pick(["<grant>", "<owning-member>:<grant>", "brief", "hunter2", "/pls", "é😀", "K", "12345678", "a".repeat(15), "a".repeat(16)]);
    default: return run(B64 + " .:=`\"'«»", rnd(24));
  }
}

/** The code-span rules need several of these close together, which `fragment` seldom gives. */
function spanFragment(): string {
  return pick(["`", "`", "``", "```", " ", " ", "\n", "\n\n", ".", ")", "*", "x", ",", "token=", "session:", "PASSWORD: ", "Authorization: Bearer ", "postgres://u:p@", "abcdefgh1", "hunter2hunter2hunter2", "<grant>", "<a-b>:<c>", '"', "«redacted:jwt»", `sk-${run(B64, 121)}`]);
}

const corpus = [...new Set([...captured(), ...ruleSamples(), ...files(), ...Array.from({ length: fuzz }, (_, k) => Array.from({ length: 1 + rnd(10) }, k % 3 === 0 ? spanFragment : fragment).join(""))])].filter((s) => s.isWellFormed());

interface Line {
  rules: string[];
  text: string;
  counts: { cls: string; n: number }[];
}
const bad = { rules: 0, redact: 0 };
let fired = 0;
let redacted = 0;
const seenRules = new Set<string>();
const dir = mkdtempSync(`${root}/data/scratch/parity-`);
try {
  for (let i = 0; i < corpus.length; ) {
    const part: string[] = [];
    for (let size = 0; i < corpus.length && part.length < 4000 && size < 4_000_000; i++) size += part[part.push(corpus[i]!) - 1]!.length;
    writeFileSync(`${dir}/in.json`, JSON.stringify(part));
    const p = Bun.spawnSync([bin, "batch", `${dir}/in.json`], { stderr: "pipe", maxBuffer: 1 << 30 });
    const lines = p.stdout.toString().split("\n");
    if (p.exitCode !== 0) throw new Error(`${bin} exited ${p.exitCode} after ${lines.length - 1} of ${part.length}: ${p.stderr.toString().slice(0, 400)}\non ${JSON.stringify(part[lines.length - 1]?.slice(0, 400))}`);
    part.forEach((text, k) => {
      const got = JSON.parse(lines[k]!) as Line;
      const differs = (what: "rules" | "redact", want: unknown, have: unknown): void => {
        if (JSON.stringify(want) === JSON.stringify(have)) return;
        if (bad[what]++ < 8) console.log(`${what} differs on ${JSON.stringify(text.slice(0, 600))}\n  ts    ${JSON.stringify(want).slice(0, 600)}\n  blood ${JSON.stringify(have).slice(0, 600)}`);
      };
      if (only !== "redact") {
        const want = secretRules(text);
        if (want.length > 0) fired++;
        for (const r of want) seenRules.add(r);
        differs("rules", want, got.rules);
      }
      if (only !== "rules") {
        const r = redact(text);
        if (r.total > 0) redacted++;
        differs("redact", { text: r.text, counts: REDACTION_CLASSES.filter((c) => r.counts[c] > 0).map((c) => [c, r.counts[c]]) }, { text: got.text, counts: got.counts.map((c) => [c.cls, c.n]) });
      }
    });
  }
} finally {
  rmSync(dir, { recursive: true });
}
if (only !== "redact") console.log(`strings: ${corpus.length - bad.rules}/${corpus.length} equal; ${fired} inputs fire, covering ${seenRules.size} of ${GITLEAKS_RULES.length + 9} rules`);
if (only !== "rules") console.log(`redact: ${corpus.length - bad.redact}/${corpus.length} equal; ${redacted} inputs are redacted`);
process.exit(bad.rules + bad.redact > 0 ? 1 : 0);
