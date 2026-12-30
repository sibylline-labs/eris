/**
 * eris-config.ts — reads `eris.config.ts`, the typed form of a repo's eris manifest, and names the
 * manifest files a directory may hold.
 *
 * The file is TypeScript for the author's editor and `tsc` alone. eris reads it as text: imports are
 * skipped, and the default export must be one literal, bare or wrapped in `defineConfig(...)`.
 *
 * Invariants:
 *  - Nothing in the file runs. A value the reader cannot take from the text (an identifier, a call, a
 *    spread, a template substitution) is refused with its line, never guessed or dropped.
 *  - A directory holds one manifest. Both files in one directory is a refusal: whichever was read,
 *    the other would be ignored without a word.
 */

export const ERIS_CONFIG_TS = "eris.config.ts";
export const ERIS_YAML = "eris.yaml";
/** The manifest files eris reads, in the order they are looked for. */
export const MANIFEST_FILES = [ERIS_CONFIG_TS, ERIS_YAML] as const;
export type ManifestFileName = (typeof MANIFEST_FILES)[number];

export const TWO_MANIFESTS = `${ERIS_CONFIG_TS} and ${ERIS_YAML} are in the same directory; keep one`;

/** A literal as written, with the 1-based line it starts on. */
export type ConfigNode =
  | { readonly kind: "object"; readonly line: number; readonly members: readonly ConfigMember[] }
  | { readonly kind: "array"; readonly line: number; readonly items: readonly ConfigNode[] }
  | { readonly kind: "scalar"; readonly line: number; readonly value: string | number | boolean | null };

export interface ConfigMember {
  readonly key: string;
  readonly line: number;
  readonly value: ConfigNode;
}

export type ErisConfigRead =
  | { readonly ok: true; readonly node: ConfigNode }
  | { readonly ok: false; readonly line: number; readonly error: string };

/** Deeper than any manifest nests; the bound keeps hostile input from exhausting the stack. */
const MAX_DEPTH = 64;
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" };

class Refused extends Error {
  constructor(
    readonly at: number,
    message: string,
  ) {
    super(message);
  }
}

class Reader {
  pos = 0;

  constructor(readonly src: string) {}

  /** What `re` (sticky) matches here, consumed; null when it does not match. */
  private take(re: RegExp): RegExpExecArray | null {
    re.lastIndex = this.pos;
    const m = re.exec(this.src);
    if (m !== null) this.pos = re.lastIndex;
    return m;
  }

  private skip(): void {
    for (;;) {
      this.take(/\s+/y);
      if (this.src.startsWith("//", this.pos)) this.take(/[^\n]*/y);
      else if (this.src.startsWith("/*", this.pos)) {
        const end = this.src.indexOf("*/", this.pos + 2);
        if (end === -1) throw new Refused(this.pos, "a comment is never closed");
        this.pos = end + 2;
      } else return;
    }
  }

  private eat(punct: string): boolean {
    this.skip();
    if (!this.src.startsWith(punct, this.pos)) return false;
    this.pos += punct.length;
    return true;
  }

  private word(): string | null {
    this.skip();
    return this.take(/[A-Za-z_$][\w$]*/y)?.[0] ?? null;
  }

  file(): ConfigNode {
    for (;;) {
      const start = (this.skip(), this.pos);
      const word = this.word();
      if (word === "import") {
        if (this.take(/\s+(?:type\s+)?[\w$\s{},*]*?\bfrom\s*(?:"[^"\n]*"|'[^'\n]*')\s*;?/y) === null) throw new Refused(start, "only 'import ... from \"...\"' is read before the config");
      } else if (word === "export" && this.word() === "default") break;
      else throw new Refused(start, "expected 'export default' and one literal config");
    }
    const node = this.root();
    this.eat(";");
    this.skip();
    if (this.pos < this.src.length) throw new Refused(this.pos, "nothing may follow the default export");
    return node;
  }

  private root(): ConfigNode {
    const start = (this.skip(), this.pos);
    const wrapped = this.take(/defineConfig\b/y) !== null;
    if (wrapped && !this.eat("(")) throw new Refused(start, "expected defineConfig({ ... })");
    const node = this.value(0);
    if (wrapped) {
      this.eat(",");
      if (!this.eat(")")) throw new Refused(this.pos, "expected ')' after the config");
      this.assertions();
    }
    if (node.kind !== "object") throw new Refused(start, "the config must be an object literal");
    return node;
  }

  /** `as const` and `satisfies Type`, which say nothing about the value. */
  private assertions(): void {
    for (;;) {
      this.skip();
      if (this.take(/as\s+const\b|satisfies\s+[A-Za-z_$][\w$.]*/y) === null) return;
    }
  }

  private value(depth: number): ConfigNode {
    this.skip();
    if (depth > MAX_DEPTH) throw new Refused(this.pos, `nested deeper than ${MAX_DEPTH} levels`);
    const node = this.literal(depth);
    this.assertions();
    return node;
  }

  private literal(depth: number): ConfigNode {
    const start = this.pos;
    const line = lineAt(this.src, start);
    if (this.eat("{")) return { kind: "object", line, members: this.members(depth) };
    if (this.eat("[")) return { kind: "array", line, items: this.items(depth) };
    const c = this.src[this.pos];
    if (c === '"' || c === "'" || c === "`") return { kind: "scalar", line, value: this.string() };
    const num = this.take(/-?(?:0|[1-9]\d*(?:_\d+)*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w$.])/y);
    if (num !== null) return { kind: "scalar", line, value: Number(num[0].replaceAll("_", "")) };
    const word = this.word();
    if (word === "true" || word === "false") return { kind: "scalar", line, value: word === "true" };
    if (word === "null") return { kind: "scalar", line, value: null };
    throw new Refused(start, word === null ? "expected a literal value" : `'${word}' is not a literal: eris reads this file and never runs it`);
  }

  private items(depth: number): ConfigNode[] {
    const out: ConfigNode[] = [];
    while (!this.eat("]")) {
      out.push(this.value(depth + 1));
      if (!this.eat(",") && !this.src.startsWith("]", this.pos)) throw new Refused(this.pos, "expected ',' or ']'");
    }
    return out;
  }

  private members(depth: number): ConfigMember[] {
    const out: ConfigMember[] = [];
    const seen = new Set<string>();
    while (!this.eat("}")) {
      this.skip();
      const at = this.pos;
      const c = this.src[at];
      const key = c === '"' || c === "'" ? this.string() : (this.word() ?? this.take(/(?:0|[1-9]\d*)(?![\w$.])/y)?.[0]);
      if (key === undefined) throw new Refused(at, "expected a plain key: spreads and computed keys cannot be read");
      if (key === "__proto__") throw new Refused(at, "'__proto__' is not a config key");
      if (seen.has(key)) throw new Refused(at, `'${key}' is written twice in one object`);
      seen.add(key);
      if (!this.eat(":")) throw new Refused(at, `'${key}' needs a value: shorthand and methods cannot be read`);
      out.push({ key, line: lineAt(this.src, at), value: this.value(depth + 1) });
      if (!this.eat(",") && !this.src.startsWith("}", this.pos)) throw new Refused(this.pos, "expected ',' or '}'");
    }
    return out;
  }

  private string(): string {
    const start = this.pos;
    const quote = this.src[this.pos++]!;
    let out = "";
    for (;;) {
      const c = this.src[this.pos];
      if (c === undefined || (c === "\n" && quote !== "`")) throw new Refused(start, "a string is never closed");
      this.pos++;
      if (c === quote) return out;
      if (c === "$" && quote === "`" && this.src[this.pos] === "{") throw new Refused(this.pos - 1, "a template substitution cannot be read without running the file");
      out += c === "\\" ? this.escape() : c;
    }
  }

  private escape(): string {
    const at = this.pos - 1;
    if (this.take(/\r?\n/y) !== null) return "";
    const hex = this.take(/x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]{1,6})\}/y);
    if (hex !== null) {
      const code = Number.parseInt((hex[1] ?? hex[2] ?? hex[3])!, 16);
      if (code > 0x10ffff) throw new Refused(at, "an escape names no character");
      return String.fromCodePoint(code);
    }
    const c = this.src[this.pos++];
    if (c === undefined || /[1-9xu]/.test(c) || (c === "0" && /\d/.test(this.src[this.pos] ?? ""))) throw new Refused(at, "an escape names no character");
    return Object.hasOwn(ESCAPES, c) ? ESCAPES[c]! : c;
  }
}

function lineAt(src: string, at: number): number {
  let line = 1;
  for (let i = src.indexOf("\n"); i !== -1 && i < at; i = src.indexOf("\n", i + 1)) line++;
  return line;
}

/** The literal an `eris.config.ts` exports, or the first thing in it that cannot be read as one. */
export function readErisConfig(text: string): ErisConfigRead {
  const src = text.replace(/^\uFEFF/, "");
  try {
    return { ok: true, node: new Reader(src).file() };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, line: lineAt(src, e.at), error: e.message };
    throw e;
  }
}

/** A literal as the plain value it writes. */
export function configValue(node: ConfigNode): unknown {
  if (node.kind === "scalar") return node.value;
  if (node.kind === "array") return node.items.map(configValue);
  return Object.fromEntries(node.members.map((m) => [m.key, configValue(m.value)]));
}

/** A manifest's text as a plain value, by its file name. Throws an `Error` that says why it does not parse. */
export function parseManifestText(name: ManifestFileName, text: string): unknown {
  if (name === ERIS_YAML) return Bun.YAML.parse(text.replace(/^\uFEFF/, ""));
  const read = readErisConfig(text);
  if (!read.ok) throw new Error(`line ${read.line}: ${read.error}`);
  return configValue(read.node);
}

/** What `parseManifestText` says a file that failed is not. */
export const manifestSyntax = (name: string): string => (name.endsWith(ERIS_YAML) ? "not YAML" : "not a config eris can read");
