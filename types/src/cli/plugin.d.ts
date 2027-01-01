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
import { type ArgSinks, type GroupArgs, type ReadOptions, type RowArgs } from "./args";
import type { CompletionDomain, Flag, FlagName, Row, SlotWord } from "./registry";
export { type ConfigMember, type ConfigNode, configValue, ERIS_CONFIG_TS, type ErisConfigRead, ERIS_YAML, type ManifestFileName, readErisConfig } from "../runtime/eris-config";
export { MANIFEST_FILES, manifestSyntax, parseManifestText, TWO_MANIFESTS };
export { erisHome, renderFailureBlock, renderWarnLines } from "../../ts/lib/eris-fail";
export { readEnv } from "../runtime/env";
export { DEFAULT_YAKS_URL, addOrgLogin, bearerUrlRefusal, isOrgId, readYaksFileConfig, readYaksFileConfigSync, exitForSlug, removeOrgLogin, RESOLVER_OWN_HEADING_SLUGS, resolveOrgBearer, resolveOrgSelection, resolveOrgSelectionSync, resolveUrl, resolveYaksBearer, selectOrgConfig, tokenOrg, writeYaksFileConfig, yaksConfigPath, yaksTokenSource, type CredentialOutcome, type OrgBearer, type OrgFailure, type OrgSelection, type OrgSlug, type OrgSurface, type OrgView, type YaksBearer, type YaksFileConfig, type YaksOrgEntry, type YaksTokenSource, type YaksUrlSource, } from "../runtime/credentials";
export { CliExit, flagLabel } from "./args";
export { sanitizeDisplay, shownWord } from "./output";
/** The bounded pool a plugin fans work out through (`src/runtime/batch.ts` loads Hera on the first batch, so the completion path stays light). */
export { resolveConcurrency, runPool } from "../runtime/batch";
export { childEnv, withoutBearers, withoutCapabilities } from "../runtime/process";
export type { RunResult } from "../runtime/process";
export type { ArgSinks, CliContext, CompletionDomain, Flag, FlagName, GroupArgs, ReadOptions, Row, RowArgs, SlotWord, VerbContext, VerbHandler };
type Rows = Readonly<Record<string, Row>>;
/** The one-word keys of a rows table: its groups. */
export type GroupsOf<R> = {
    [K in keyof R & string]: K extends `${string} ${string}` ? never : K;
}[keyof R & string];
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
export declare function definePlugin<const R extends Rows>(plugin: {
    readonly name: string;
    readonly product?: string;
    readonly rows: R;
    readonly handlers: {
        readonly [G in GroupsOf<R>]: () => Promise<VerbHandler>;
    };
    readonly jsonFix?: string;
}): ErisPlugin<R>;
/**
 * A handler's argv, read from its row: the row's flags and operands exactly,
 * typed from the row's literal declaration. Help goes to stdout and returns
 * null (the handler returns 0); a refusal goes to stderr, then `CliExit(1)`.
 */
export declare function readArgs<R extends Rows, P extends keyof R & string>(rows: R, path: P, argv: readonly string[], io: ArgSinks, opts?: ReadOptions): RowArgs<R[P]> | null;
/** A group handler's first word: `bare`, `help`, one of the group's subs, or
 *  `unknown`. `group` is a group or a sub with subs of its own (`"yak config"`). */
export declare function groupArgs<R extends Rows>(rows: R, group: GroupsOf<R> | (keyof R & `${string} ${string}`), argv: readonly string[]): GroupArgs<never> | {
    readonly kind: "sub";
    readonly sub: string;
    readonly rest: string[];
};
/** An extension spec's flag key as the flag typed on the command line (`noRedact` is `--no-redact`), as Hera names it. */
export declare const extensionFlagName: (key: string) => FlagName;
/**
 * `row` with the flags of a `HeraCli.extension` spec, so the flags join the row's parse, help, help
 * JSON and completion from the one declaration. A flag the row already has is refused: two owners
 * would read one value. The spec's `completeValue` words are not offered: a row completes operands,
 * not flag values.
 */
export declare function extendRow<R extends Row>(path: string, row: R, spec: HeraCliExtensionSpec<any>): R;
/**
 * Run another eris verb as a child of this one: the binary itself when
 * compiled, else this bun on the same entry, with `--no-env-file
 * --config=/dev/null` like every bun eris launches. For a plugin that must
 * hand work to a verb another plugin owns (`plugin-imports-sdk-only` keeps it
 * from importing that plugin). Goes through the subprocess adapter, so the
 * deadline kills the whole tree. The adapter loads on the first call, not at
 * shell start.
 */
export declare function runErisVerb(argv: readonly string[], opts: {
    env: Record<string, string | undefined>;
    timeoutMs: number;
    cwd?: string;
}): Promise<RunResult>;
/**
 * Run an external binary (`git`, say) through the subprocess adapter: argv
 * only, never a shell, and the deadline kills the whole tree. A plugin reaches
 * a tool here instead of spawning it (`plugin-imports-sdk-only`). The adapter
 * loads on the first call, not at shell start.
 */
export declare function runCommand(argv: readonly string[], opts: {
    env: Record<string, string | undefined>;
    timeoutMs: number;
    cwd?: string;
    input?: string | Buffer;
}): Promise<RunResult>;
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
export type NearestErisYaml = {
    readonly ok: true;
    readonly path: string;
    readonly value: unknown;
} | {
    readonly ok: false;
    readonly path: string;
    readonly error: string;
};
export declare function nearestErisYaml(startDir: string): Promise<NearestErisYaml | undefined>;
