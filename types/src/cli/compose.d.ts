/**
 * compose.ts — core rows plus plugin rows, merged once, before anything is
 * derived from them.
 *
 * `composeCli` is called by a distribution's entry (src/main.ts composes the
 * build's list, plugins/index.ts). Its result, a `Cli`, is what the router,
 * the `--output json` allow-list, completion and the top-level help read, so a
 * plugin's rows reach every plane a core row does with no core edit.
 *
 * A plugin that would break a plane is refused here, at composition, which
 * runs when the build validates its plugin list (src/build.ts) and when the
 * program starts:
 *
 *   - a group that collides with a built-in, an argv shape or another plugin;
 *   - anything but a `ts` implementation (a row from untyped code can name
 *     one the type does not allow, and no other runs);
 *   - a sub row with no parent, a group with no handler, a handler with no group;
 *   - `json: true` on a group that has subs: the allow-list would accept every
 *     sub, including one added later with no machine rendering. Each sub that
 *     renders JSON says so on its own row, so the allow-list fails closed. A row
 *     that is itself a verb (it declares `flags`) and has subs is the one exception:
 *     its own rendering needs the entry, and its subs say so on their own rows too;
 *   - a completion slot the emitted script cannot hold (`complete` on a row, core's
 *     or a plugin's): a word that is not shell-safe, a domain helper or library text that fails
 *     src/cli/commands/completion/domain.ts, or one domain (or one helper
 *     function) given two different texts across the build;
 *   - a `menu` that is not a handler thunk, or a `completionNote` that is not
 *     one or more non-empty lines of printable ASCII.
 *
 * A distribution may own the bare program (`eris` with no arguments): its
 * `menu` handler replaces core's usage there; `-h` and `--help` stay the usage,
 * and say that bare `eris` is interactive. It may also add a paragraph to
 * `eris completion --help` (`completionNote`).
 *
 * Entitlements are not composition: a `Cli` says which product each plugin
 * group belongs to, and `lockedProduct` checks a workspace's entitlements
 * against it per command line.
 */
import type { VerbHandler } from "../main";
import type { ErisPlugin } from "./plugin";
import { type Impl, type Row } from "./registry";
type Rows = Readonly<Record<string, Row>>;
type Handlers = Readonly<Record<string, () => Promise<VerbHandler>>>;
export declare class PluginCompositionError extends Error {
    name: string;
}
export interface PluginGroup {
    readonly group: string;
    readonly summary: string;
    readonly plugin: string;
    readonly product?: string;
}
export interface Cli {
    /** Core rows and every plugin's rows. */
    readonly registry: Rows;
    readonly table: Readonly<Record<string, Impl>>;
    readonly handlers: Handlers;
    readonly jsonSurfaces: Readonly<Record<string, true | readonly string[]>>;
    /** The `output-json-unsupported` fix text: core's, with each plugin's `jsonFix`, or a line per json row, in its plugin slot. */
    readonly jsonFix: string;
    /** The plugin groups, in composition order. */
    readonly groups: readonly PluginGroup[];
    /** Whether the bare program is a distribution's menu: the top-level usage then points at it. */
    readonly hasMenu: boolean;
    /** The distribution's paragraph of `eris completion --help` (`ComposeOptions.completionNote`), or null. */
    readonly completionNote: string | null;
}
/** A composed CLI and the workspace's entitlements: what one command line runs against. */
export interface Session {
    readonly cli: Cli;
    readonly entitled: ReadonlySet<string>;
}
/** The entitlements a command line has when its caller supplies none: no
 *  product, so every product-gated plugin group is locked. */
export declare const NO_ENTITLEMENTS: ReadonlySet<string>;
export interface ComposeOptions {
    /** The bare program's handler (`eris` with no arguments); core's usage when absent.
     *  The top-level usage then also says `Run 'eris' without arguments for interactive mode.` */
    readonly menu?: () => Promise<VerbHandler>;
    /** A paragraph `eris completion --help` prints after core's description: what
     *  this distribution's completion domains offer. One or more lines of printable
     *  ASCII, none empty, no trailing newline. */
    readonly completionNote?: string;
}
export declare function composeCli(coreRows: Rows, coreHandlers: Handlers, plugins: readonly ErisPlugin[], opts?: ComposeOptions): Cli;
/** The product `group` needs and the session has not bought, else undefined. */
export declare function lockedProduct(session: Session, group: string): string | undefined;
/** The top-level help's command lines: each core group, then each plugin
 *  group (a locked one marked), every summary starting in one column. */
export declare function commandLines(session: Session): string;
/**
 * What a locked command line prints. Help (`--help` ahead of any `--`) is the
 * deepest row's generated help plus why it is locked, on stdout, exit 0: it
 * reads the rows only, never the plugin's handler. Anything else is the
 * `command-locked` block on stderr, exit 1.
 */
export declare function lockedOutcome(session: Session, product: string, words: readonly string[], help: boolean, home: string): {
    stream: "stdout" | "stderr";
    text: string;
    rc: number;
};
export {};
