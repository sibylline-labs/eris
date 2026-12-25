/**
 * emit-types.ts — emit `.d.ts` declaration files into `types/` for every
 * `package.json` `exports` entrypoint, and rewrite internal `eris/*` `tsconfig`
 * path aliases to relative paths so external consumers' `tsc` resolves full
 * types without copying `tsconfig.json` `paths` or type-checking `eris` source.
 *
 *   bun scripts/emit-types.ts           write `types/` from a fresh emit
 *   bun scripts/emit-types.ts --check   exit 1 when `types/` differs from fresh emit
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";

export const REPO = join(import.meta.dir, "..");
export const TYPES_DIR = join(REPO, "types");

type ExportTarget = string | { readonly types?: string; readonly default: string };

interface RootManifest {
  readonly exports: Readonly<Record<string, ExportTarget>>;
}

function readManifest(): RootManifest {
  return JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as RootManifest;
}

export function defaultExportTarget(target: ExportTarget): string {
  return typeof target === "string" ? target : target.default;
}

/** Map from `"eris/<subpath>"` to absolute extensionless `.d.ts` target inside `types/`. */
function buildAliasTargets(exportsMap: Readonly<Record<string, ExportTarget>>): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const [key, target] of Object.entries(exportsMap)) {
    if (key === ".") continue;
    const rel = defaultExportTarget(target).replace(/^\.\//, "").replace(/\.tsx?$/, "");
    aliases.set(`eris/${key.slice(2)}`, join(TYPES_DIR, rel));
  }
  return aliases;
}

/** Rewrite AST module-specifier literals matching `aliases` to relative POSIX paths. */
export function rewriteAliasSpecifiers(absFilePath: string, text: string, aliases: ReadonlyMap<string, string>): string {
  const sf = ts.createSourceFile(absFilePath, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const edits: { start: number; end: number; replacement: string }[] = [];

  const maybeRewrite = (lit: ts.StringLiteral) => {
    const target = aliases.get(lit.text);
    if (target === undefined) return;
    let rel = relative(dirname(absFilePath), target).split("\\").join("/");
    if (!rel.startsWith(".")) rel = `./${rel}`;
    const raw = text.slice(lit.getStart(sf), lit.getEnd());
    const quote = raw.startsWith("'") ? "'" : '"';
    edits.push({ start: lit.getStart(sf), end: lit.getEnd(), replacement: `${quote}${rel}${quote}` });
  };

  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      maybeRewrite(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      maybeRewrite(node.argument.literal);
    } else if (ts.isExternalModuleReference(node) && ts.isStringLiteral(node.expression)) {
      maybeRewrite(node.expression);
    } else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
      maybeRewrite(node.name);
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  if (edits.length === 0) return text;
  edits.sort((a, b) => b.start - a.start);
  let out = text;
  for (const e of edits) {
    out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
  }
  return out;
}

/** Emit every `package.json` `exports` entrypoint's declarations into an in-memory `Map<repoRelPath, content>`. */
export function emitTypes(): Map<string, string> {
  const manifest = readManifest();
  const aliases = buildAliasTargets(manifest.exports);
  const entryFiles = Object.values(manifest.exports).map((t) => join(REPO, defaultExportTarget(t).replace(/^\.\//, "")));

  const configPath = join(REPO, "tsconfig.json");
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) {
    throw new Error(ts.formatDiagnosticsWithColorAndContext([configFile.error], {
      getCurrentDirectory: () => REPO,
      getCanonicalFileName: (f) => f,
      getNewLine: () => "\n",
    }));
  }
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, REPO);
  const options: ts.CompilerOptions = {
    ...parsed.options,
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
    declarationMap: false,
    composite: false,
    incremental: false,
    outDir: TYPES_DIR,
    rootDir: REPO,
    newLine: ts.NewLineKind.LineFeed,
  };

  const host = ts.createCompilerHost(options);
  const emitted = new Map<string, string>();
  host.writeFile = (fileName, data) => {
    const abs = fileName.startsWith("/") ? fileName : join(REPO, fileName);
    const rewritten = rewriteAliasSpecifiers(abs, data, aliases);
    const rel = relative(REPO, abs).split("\\").join("/");
    emitted.set(rel, rewritten);
  };

  const program = ts.createProgram(entryFiles, options, host);
  const preDiagnostics = ts.getPreEmitDiagnostics(program);
  const emitResult = program.emit();
  const diagnostics = [...preDiagnostics, ...emitResult.diagnostics].filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (diagnostics.length > 0) {
    throw new Error(ts.formatDiagnostics(diagnostics, {
      getCurrentDirectory: () => REPO,
      getCanonicalFileName: (f) => f,
      getNewLine: () => "\n",
    }));
  }
  if (emitted.size === 0) {
    throw new Error("emit-types: TypeScript emitted no declaration files");
  }

  // Verify every declared `exports[*].types` target was produced.
  for (const [key, target] of Object.entries(manifest.exports)) {
    if (typeof target !== "string" && target.types !== undefined) {
      const rel = target.types.replace(/^\.\//, "");
      if (!emitted.has(rel)) {
        throw new Error(`emit-types: declared types target for ${key} (${rel}) was not emitted`);
      }
    }
  }

  return new Map([...emitted.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(abs));
    else if (entry.isFile()) out.push(relative(REPO, abs).split("\\").join("/"));
  }
  return out.sort();
}

export interface TypesDiff {
  readonly missing: readonly string[];
  readonly extra: readonly string[];
  readonly changed: readonly string[];
}

export function diffTypes(expected: ReadonlyMap<string, string>): TypesDiff {
  const onDisk = new Set(walkFiles(TYPES_DIR));
  const missing: string[] = [];
  const changed: string[] = [];
  for (const [rel, body] of expected) {
    if (!onDisk.has(rel)) missing.push(rel);
    else if (readFileSync(join(REPO, rel), "utf8") !== body) changed.push(rel);
  }
  const extra = [...onDisk].filter((rel) => !expected.has(rel));
  return { missing, extra, changed };
}

function main(argv: string[]): number {
  const { values } = parseArgs({
    args: argv,
    options: { check: { type: "boolean", default: false } },
    strict: true,
    allowPositionals: false,
  });
  const expected = emitTypes();
  if (values.check) {
    const d = diffTypes(expected);
    for (const f of d.missing) console.error(`missing: ${f}`);
    for (const f of d.extra) console.error(`extra: ${f}`);
    for (const f of d.changed) console.error(`changed: ${f}`);
    const total = d.missing.length + d.extra.length + d.changed.length;
    if (total > 0) {
      console.error(`emit-types: ${total} file(s) out of date; run: bun run emit-types`);
      return 1;
    }
    console.error(`emit-types: ${expected.size} declaration file(s) up to date`);
    return 0;
  }

  rmSync(TYPES_DIR, { recursive: true, force: true });
  for (const [rel, body] of expected) {
    const abs = join(REPO, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  }
  console.error(`emit-types: wrote ${expected.size} declaration file(s) to types/`);
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
