/**
 * Generates rules.blood from packages/outbound-scan/src/gitleaks-rules.ts:
 *   bun spikes/blood/scan/gen.ts > <scan>/rules.blood
 *
 * Blood's `regex` package reads `\w \d \s \b` and case folding as Unicode; a JavaScript RegExp without the
 * `u` flag does not. So each source is re-spelt with explicit classes and explicit case pairs, and no flag
 * is left: what the emitted pattern matches is what the JavaScript one matches, whatever either engine's defaults.
 */
import { GITLEAKS_GLOBAL_ALLOW, GITLEAKS_RULES, type GitleaksPattern } from "../../../packages/outbound-scan/src/gitleaks-rules";

const SPACE = "\\t\\n\\x0B\\x0C\\r \\x{A0}\\x{1680}\\x{2000}-\\x{200A}\\x{2028}\\x{2029}\\x{202F}\\x{205F}\\x{3000}\\x{FEFF}";
/** The complement of SPACE, for a `\\S` inside a class. */
const NOT_SPACE = "\\x{0}-\\x{8}\\x{E}-\\x{1F}\\x{21}-\\x{9F}\\x{A1}-\\x{167F}\\x{1681}-\\x{1FFF}\\x{200B}-\\x{2027}\\x{202A}-\\x{202E}\\x{2030}-\\x{205E}\\x{2060}-\\x{2FFF}\\x{3001}-\\x{D7FF}\\x{E000}-\\x{FEFE}\\x{FF00}-\\x{10FFFF}";
const LETTER = /[A-Za-z]/;
const swap = (c: string) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase());

/** One literal character, spelt so neither a class nor the outside reads it as syntax. Only a metacharacter gets a backslash: `\\<` is refused. */
function lit(code: number): string {
  if (code > 0x7e || code < 0x20) return `\\x{${code.toString(16).toUpperCase()}}`;
  const c = String.fromCharCode(code);
  return /[\\^$.|?*+()[\]{}&~#-]/.test(c) ? `\\${c}` : c;
}

/** A JavaScript regex source (no `u`, no lookaround, no backreference) as a `regex` pattern. */
export function translate(p: GitleaksPattern): string {
  const s = p.source;
  let i = 0;
  const bad = (why: string): never => {
    throw new Error(`${why} at ${i} in ${s}`);
  };
  /** After the backslash at `i`: a character code, or a class letter. */
  const escape = (): number | string => {
    const c = s[i + 1]!;
    i += 2;
    if (c === "x") {
      const code = Number.parseInt(s.slice(i, i + 2), 16);
      i += 2;
      return code;
    }
    const control = { n: 10, r: 13, t: 9, f: 12, v: 11 }[c];
    if (control !== undefined) return control;
    if ("wdsSbB".includes(c)) return c;
    if (/[A-Za-z0-9]/.test(c)) return bad(`escape \\${c}`);
    return c.charCodeAt(0);
  };
  const klass = (icase: boolean): string => {
    i++;
    const negated = s[i] === "^";
    if (negated) i++;
    if (s[i] === "]") {
      i++;
      return negated ? "(?s:.)" : bad("empty class");
    }
    let out = "";
    const one = (): number | string => (s[i] === "\\" ? escape() : s.charCodeAt(i++));
    while (s[i] !== "]") {
      const lo = one();
      if (typeof lo === "string") {
        out += lo === "w" ? "0-9A-Za-z_" : lo === "d" ? "0-9" : lo === "s" ? SPACE : lo === "S" ? NOT_SPACE : bad(`\\${lo} in a class`);
        continue;
      }
      let hi = lo;
      if (s[i] === "-" && s[i + 1] !== "]") {
        i++;
        const to = one();
        if (typeof to === "string") bad("a range to a class");
        hi = to as number;
      }
      out += hi === lo ? lit(lo) : `${lit(lo)}-${lit(hi)}`;
      if (!icase) continue;
      for (const [a, z] of [[0x41, 0x5a], [0x61, 0x7a]] as const) {
        const from = Math.max(lo, a);
        const to = Math.min(hi, z);
        if (from > to) continue;
        out += from === to ? lit(from ^ 0x20) : `${lit(from ^ 0x20)}-${lit(to ^ 0x20)}`;
      }
    }
    i++;
    return `[${negated ? "^" : ""}${out}]`;
  };
  const group = (icase: boolean, dotall: boolean): string => {
    let out = "";
    while (i < s.length && s[i] !== ")") {
      const c = s[i]!;
      if (c === "(") {
        const m = /^\((?:\?(?:(<[A-Za-z_]\w*>)|([a-z]*)(?:-([a-z]*))?:))?/.exec(s.slice(i))!;
        if (m[0] === "(" && s[i + 1] === "?") bad("group");
        i += m[0].length;
        const inner = group((icase || !!m[2]?.includes("i")) && !m[3]?.includes("i"), dotall || !!m[2]?.includes("s"));
        if (s[i] !== ")") bad("unclosed group");
        i++;
        out += `${m[0] === "(" || m[1] ? "(" : "(?:"}${inner})`;
      } else if (c === "[") out += klass(icase);
      else if (c === "\\") {
        const e = escape();
        if (typeof e === "number") out += icase && LETTER.test(String.fromCharCode(e)) ? bad("escaped letter") : lit(e);
        else if (e === "b" || e === "B") out += `(?-u:\\${e})`;
        else out += e === "w" ? "[0-9A-Za-z_]" : e === "d" ? "[0-9]" : e === "s" ? `[${SPACE}]` : `[^${SPACE}]`;
      } else if (c === ".") {
        i++;
        out += dotall ? "(?s:.)" : "[^\\n\\r\\x{2028}\\x{2029}]";
      } else if (c === "^" || c === "$") {
        i++;
        out += c === "^" ? "\\A" : "\\z";
      } else if ("|*+?".includes(c)) {
        i++;
        out += c;
      } else {
        const q = c === "{" ? /^\{\d+(?:,\d*)?\}/.exec(s.slice(i)) : null;
        if (q) {
          i += q[0].length;
          out += q[0];
        } else {
          i++;
          out += icase && LETTER.test(c) ? `[${c}${swap(c)}]` : lit(c.charCodeAt(0));
        }
      }
    }
    return out;
  };
  if (/[^imsuy]/.test(p.flags) || /[msuy]/.test(p.flags)) bad(`flags ${p.flags}`);
  const out = group(p.flags.includes("i"), false);
  if (i !== s.length) bad("unbalanced )");
  return out;
}

const str = (s: string) => `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("$", "$$$$")}"`;
const list = (xs: readonly string[]) => `[${xs.map(str).join(", ")}]`;

if (import.meta.main) {
  const out = [
    "/// GENERATED by gen.ts from packages/outbound-scan/src/gitleaks-rules.ts (gitleaks, MIT licensed). Do not edit.",
    "namespace scan",
    "",
    `priv const GLOBAL_ALLOW: Vec<str> = ${list(GITLEAKS_GLOBAL_ALLOW.regexes.map(translate))}`,
    "",
    `priv const GLOBAL_STOPWORDS: Vec<str> = ${list(GITLEAKS_GLOBAL_ALLOW.stopwords)}`,
    "",
    "priv const RULES: Vec<Rule> = [",
  ];
  for (const r of GITLEAKS_RULES) {
    const f = [`id: ${str(r.id)}`, `pattern: ${str(translate(r))}`, `keywords: ${list(r.keywords)}`];
    if (r.entropy !== undefined) f.push(`entropy: ${Number.isInteger(r.entropy) ? `${r.entropy}.0` : r.entropy}`);
    if (r.secretGroup !== undefined) f.push(`group: ${r.secretGroup}`);
    if (r.allow) f.push(`allow: ${list(r.allow.regexes.map(translate))}`, `allow_words: ${list(r.allow.stopwords)}`, `allow_match: ${r.allow.target === "match"}`);
    out.push(`    Rule { ${f.join(", ")} },`);
  }
  out.push("]");
  console.log(out.join("\n"));
}
