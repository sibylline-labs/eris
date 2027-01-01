/**
 * plugin.ts — the plugin SDK: the contract a plugin is written against, and
 * the one eris module a plugin imports (the `plugin-imports-sdk-only`
 * ast-grep rule in rules/ holds it).
 *
 * A plugin is a package exporting registry rows plus handlers:
 *
 *   - `rows`: pure data, the same `Row` shape as src/cli/registry.ts. A group
 *     row (one word) says `impl: "ts"`; sub rows hang off it. The router table,
 *     the argv parse, the `--output json` allow-list, completion and the
 *     top-level help all derive from them once composed (src/cli/compose.ts).
 *   - `handlers`: one thunk per group, `async () => (await import("./x")).run`.
 *     The manifest is read on every command line, `eris completion` included,
 *     and a thunk is called only on dispatch, so plugin code never loads at
 *     shell start (`plugin-manifest-lazy-handlers`).
 *   - `product`: absent for a plugin every workspace gets; else the product a
 *     workspace must have bought, without which its commands render as locked.
 *
 * Composition is build-time: a distribution's entry composes core with its
 * plugin list and hands the result to `runProgram` (src/main.ts). There is no
 * runtime plugin loader. docs/dev/PLUGINS.md is the authoring guide.
 *
 * Everything here is on the completion path through the manifests: it imports
 * only modules that path already loads.
 */

import { MANIFEST_FILES, manifestSyntax, parseManifestText, TWO_MANIFESTS } from "../runtime/eris-config";
import type { HeraCliExtensionSpec } from "@sibylline-labs/hera/cli/manifest";
import type { CliContext, VerbContext, VerbHandler } from "../main";
import type { RunResult } from "../runtime/process";
import { type ArgSinks, type GroupArgs, groupArgsIn, type ReadOptions, readRowArgs, type RowArgs } from "./args";
import type { CompletionDomain, Flag, FlagName, Row, SlotWord } from "./registry";

export { type ConfigMember, type ConfigNode, configValue, ERIS_CONFIG_TS, type ErisConfigRead, ERIS_YAML, type ManifestFileName, readErisConfig } from "../runtime/eris-config";
export { MANIFEST_FILES, manifestSyntax, parseManifestText, TWO_MANIFESTS };
export { erisHome, renderFailureBlock, renderWarnLines } from "../../ts/lib/eris-fail";
export { readEnv } from "../runtime/env";
export {
  DEFAULT_YAKS_URL,
  addOrgLogin,
  bearerUrlRefusal,
  isOrgId,
  readYaksFileConfig,
  readYaksFileConfigSync,
  exitForSlug,
  removeOrgLogin,
  RESOLVER_OWN_HEADING_SLUGS,
  resolveOrgBearer,
  resolveOrgSelection,
  resolveOrgSelectionSync,
  resolveUrl,
  resolveYaksBearer,
  selectOrgConfig,
  tokenOrg,
  writeYaksFileConfig,
  yaksConfigPath,
  yaksTokenSource,
  type CredentialOutcome,
  type OrgBearer,
  type OrgFailure,
  type OrgSelection,
  type OrgSlug,
  type OrgSurface,
  type OrgView,
  type YaksBearer,
  type YaksFileConfig,
  type YaksOrgEntry,
  type YaksTokenSource,
  type YaksUrlSource,
} from "../runtime/credentials";
export { CliExit, flagLabel } from "./args";
export { sanitizeDisplay, shownWord } from "./output";
/** The bounded pool a plugin fans work out through (`src/runtime/batch.ts` loads Hera on the first batch, so the completion path stays light). */
export { resolveConcurrency, runPool } from "../runtime/batch";
export { childEnv, withoutBearers, withoutCapabilities } from "../runtime/process";
export type { RunResult } from "../runtime/process";
export type { ArgSinks, CliContext, CompletionDomain, Flag, FlagName, GroupArgs, ReadOptions, Row, RowArgs, SlotWord, VerbContext, VerbHandler };

type Rows = Readonly<Record<string, Row>>;

/** The one-word keys of a rows table: its groups. */
export type GroupsOf<R> = { [K in keyof R & string]: K extends `${string} ${string}` ? never : K }[keyof R & string];

export interface ErisPlugin<R extends Rows = Rows> {
  /** Unique across a build; named in every composition refusal. */
  readonly name: string;
  readonly product?: string;
  readonly rows: R;
  readonly handlers: Readonly<Record<string, () => Promise<VerbHandler>>>;
  /**
   * The plugin's lines in the `output-json-unsupported` fix text, written
   * like core's (src/cli/output.ts): `  eris <verb>`, then from column 43 the
   * JSON shape it prints, each line ending in a newline. Absent, compose
   * writes one line per json row from its summary.
   */
  readonly jsonFix?: string;
}

/** A plugin, with a handler required for each group its rows declare. */
export function definePlugin<const R extends Rows>(plugin: {
  readonly name: string;
  readonly product?: string;
  readonly rows: R;
  readonly handlers: { readonly [G in GroupsOf<R>]: () => Promise<VerbHandler> };
  readonly jsonFix?: string;
}): ErisPlugin<R> {
  return plugin;
}

/**
 * A handler's argv, read from its row: the row's flags and operands exactly,
 * typed from the row's literal declaration. Help goes to stdout and returns
 * null (the handler returns 0); a refusal goes to stderr, then `CliExit(1)`.
 */
export function readArgs<R extends Rows, P extends keyof R & string>(
  rows: R,
  path: P,
  argv: readonly string[],
  io: ArgSinks,
  opts: ReadOptions = {},
): RowArgs<R[P]> | null {
  return readRowArgs(path, rows[path]!, argv, io, opts);
}

/** A group handler's first word: `bare`, `help`, one of the group's subs, or
 *  `unknown`. `group` is a group or a sub with subs of its own (`"yak config"`). */
export function groupArgs<R extends Rows>(rows: R, group: GroupsOf<R> | (keyof R & `${string} ${string}`), argv: readonly string[]) {
  return groupArgsIn(rows, group, argv);
}

/** An extension spec's flag key as the flag typed on the command line (`noRedact` is `--no-redact`), as Hera names it. */
export const extensionFlagName = (key: string): FlagName => `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

/**
 * `row` with the flags of a `HeraCli.extension` spec, so the flags join the row's parse, help, help
 * JSON and completion from the one declaration. A flag the row already has is refused: two owners
 * would read one value. The spec's `completeValue` words are not offered: a row completes operands,
 * not flag values.
 */
export function extendRow<R extends Row>(path: string, row: R, spec: HeraCliExtensionSpec<any>): R {
  const own = row.flags ?? [];
  const added = Object.entries(spec.flags as HeraCliExtensionSpec["flags"]).map(([key, f]): Flag => ({
    name: extensionFlagName(key),
    takesValue: f.kind !== "boolean",
    summary: f.summary,
    ...(f.repeatable ? { repeatable: true } : {}),
    ...(f.alias !== undefined ? { alias: f.alias } : {}),
    ...(f.valueName !== undefined ? { valueName: f.valueName } : {}),
  }));
  for (const f of added) {
    if (own.some((o) => o.name === f.name || (f.alias !== undefined && o.alias === f.alias))) throw new Error(`an extension of 'eris ${path}' declares ${f.name}, which the command already has`);
  }
  const usage = row.usage === undefined ? {} : { usage: [row.usage, ...added.map((f) => `[${f.name}${f.takesValue ? ` <${f.valueName ?? "value"}>` : ""}]`)].join(" ") };
  return { ...row, ...usage, flags: [...own, ...added] };
}

/**
 * Run another eris verb as a child of this one: the binary itself when
 * compiled, else this bun on the same entry, with `--no-env-file
 * --config=/dev/null` like every bun eris launches. For a plugin that must
 * hand work to a verb another plugin owns (`plugin-imports-sdk-only` keeps it
 * from importing that plugin). Goes through the subprocess adapter, so the
 * deadline kills the whole tree. The adapter loads on the first call, not at
 * shell start.
 */
export async function runErisVerb(argv: readonly string[], opts: { env: Record<string, string | undefined>; timeoutMs: number; cwd?: string }): Promise<RunResult> {
  const [{ nodeRunner }, { isCompiled }] = await Promise.all([import("../runtime/process"), import("../runtime/home")]);
  const self = isCompiled ? [process.execPath] : [process.execPath, "--no-env-file", "--config=/dev/null", Bun.main];
  return nodeRunner.run([...self, ...argv], { timeoutMs: opts.timeoutMs, env: opts.env, ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}) });
}

/**
 * Run an external binary (`git`, say) through the subprocess adapter: argv
 * only, never a shell, and the deadline kills the whole tree. A plugin reaches
 * a tool here instead of spawning it (`plugin-imports-sdk-only`). The adapter
 * loads on the first call, not at shell start.
 */
export async function runCommand(
  argv: readonly string[],
  opts: { env: Record<string, string | undefined>; timeoutMs: number; cwd?: string; input?: string | Buffer },
): Promise<RunResult> {
  const { nodeRunner } = await import("../runtime/process");
  return nodeRunner.run(argv, {
    timeoutMs: opts.timeoutMs,
    env: opts.env,
    ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    ...(opts.input !== undefined ? { input: opts.input } : {}),
  });
}

/** A checkout never nests this deep; the bound keeps a symlink cycle from making the walk unbounded. */
const ERIS_YAML_WALK_MAX_DEPTH = 64;

/**
 * The nearest manifest (`eris.config.ts` or `eris.yaml`) at or above `startDir`, parsed but never merged
 * (no root/leaf merge, no excludes or overrides): its path and its YAML value.
 * The walk stops at the enclosing git checkout's root (a `.git` directory holding
 * `HEAD`, or a `.git` file starting `gitdir:`; a stray empty `.git` is not one), so it never reads a sibling repo's manifest above this one, and
 * at a hard depth bound. The nearest manifest wins even when it is unreadable
 * or does not parse, and when a directory holds both files: that is `{ok: false, path, error}`, never a throw, and the walk
 * does not go past it, so a caller that must not ignore a broken manifest can
 * refuse it. A `.git` on the walk that cannot be inspected (EACCES, EIO, ...)
 * is `{ok: false}` too, with that `.git` as the path: whether the walk has left
 * the checkout is unknown, so it stops. No manifest is `undefined`. The fs modules load on the first
 * call, not at shell start.
 */
export type NearestErisYaml =
  | { readonly ok: true; readonly path: string; readonly value: unknown }
  | { readonly ok: false; readonly path: string; readonly error: string };

export async function nearestErisYaml(startDir: string): Promise<NearestErisYaml | undefined> {
  const [{ promises: fs }, { dirname, join }, { probeGitCheckoutRoot }] = await Promise.all([import("node:fs"), import("node:path"), import("../runtime/git-checkout")]);
  let dir = startDir;
  for (let i = 0; i < ERIS_YAML_WALK_MAX_DEPTH; i++) {
    const found: { name: (typeof MANIFEST_FILES)[number]; path: string; raw: string }[] = [];
    for (const name of MANIFEST_FILES) {
      const path = join(dir, name);
      try {
        found.push({ name, path, raw: await fs.readFile(path, "utf8") });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ENOENT") return { ok: false, path, error: `unreadable (${code ?? "read failed"})` };
      }
    }
    const [manifest, second] = found;
    if (second !== undefined) return { ok: false, path: dir, error: TWO_MANIFESTS };
    if (manifest !== undefined) {
      const { name, path, raw } = manifest;
      try {
        return { ok: true, path, value: parseManifestText(name, raw) };
      } catch (err) {
        return { ok: false, path, error: `${manifestSyntax(name)} (${err instanceof Error ? err.message : "parse failed"})` };
      }
    }
    const checkout = probeGitCheckoutRoot(dir);
    if (checkout.kind === "unknown") return { ok: false, path: checkout.path, error: `checkout marker cannot be inspected (${checkout.code})` };
    if (checkout.kind === "root") return undefined;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}
