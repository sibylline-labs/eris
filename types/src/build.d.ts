/**
 * build.ts — compile an eris distribution into one executable with `Bun.build`:
 * this repository's (scripts/build.ts), or another repository's that depends on
 * this package and calls `build` from `eris/sdk` (docs/dev/PLUGINS.md#distributions).
 * It builds for the host unless given a `target`. The host's binary is compiled
 * ahead of time to machine code (`AOT`); a build for any other target, or on a
 * bun older than 1.5.0, is bytecode. `BuildResult.aot` says which one was built.
 *
 * What the binary carries:
 *
 *   - the program: the distribution's entry and everything it imports, this
 *     package's core included, with every third-party package bundled, except a
 *     specifier a `stubs` entry matches, which bundles as a module that throws if
 *     evaluated. A stub is how a binary leaves out a module it must not carry (a
 *     native library would be extracted to a temp dir and loaded from there).
 *     Marking it `external` does not work: a single-file compile hoists an
 *     external's static import to the top of the bundle, so every verb would fail
 *     at startup without a `node_modules`;
 *   - the files eris reads at runtime, as the virtual module `eris:assets`
 *     (relative path → text): every file under each `assetRoots` entry, and every
 *     `docs/*.md` the bundled source names (a `docs:` line or a `fix:` text), taken
 *     from the first of `docRoots` that has it. `src/runtime/home.ts` writes them
 *     to a per-build cache home;
 *   - the agent skills the build publishes (`skills/<name>/`, src/runtime/skills.ts),
 *     from the first of `skillRoots` that holds each name, as assets under
 *     `skills/`, so `eris skills install` installs the skills of the build that
 *     runs it;
 *   - `__ERIS_BUILD_ID__`: a content hash of those assets, the release repository
 *     and the source (the distribution's and this package's), prefixed by `tag`
 *     when given, so a rebuild with any change gets a new home;
 *   - `__ERIS_RELEASE_REPO__`: where the build's own releases are published
 *     (`releaseRepo()`, src/runtime/home.ts), so one distribution's binary never
 *     takes another's release for its own;
 *   - `__ERIS_VERSION__`: the `tag`, or `dev` for an untagged build (`VERSION`), which
 *     `eris --version` prints and `eris update` compares with the release it finds;
 *   - `__ERIS_VERSION_EXTRA__`: the one line a distribution adds to `eris --version`
 *     (`versionExtra`: the core it was built on, say), or null;
 *   - `__ERIS_DOCS_BASE__`: the URL a failure block's second `docs:` line appends the
 *     doc path to (`docsBase`), so a distribution links its own docs.
 *
 * The last three are the distribution's identity (`DistributionIdentity`), checked
 * by the rule `runProgram({ identity })` applies to a run from source
 * (`resolveIdentity`, src/runtime/home.ts). In the binary the baked values win
 * over whatever its entry hands `runProgram`.
 *
 * The plugin list is composed here first (src/cli/compose.ts), so a refused plugin
 * fails the build, not the binary's first command.
 *
 * The executable never autoloads a `.env` or `bunfig.toml` from the caller's cwd
 * (both default ON for a bun executable): a service dir's generated `.env` would
 * land in the environment, and a `bunfig.toml` preload would run as eris code.
 * The `eris` shim passes `--no-env-file --config=/dev/null` for the same reason.
 *
 * Build time only: `eris/sdk` loads this module on the first `build()` call, so
 * a binary carries it but never evaluates it.
 */
import type { ErisPlugin } from "./cli/plugin";
import { type DistributionIdentity } from "./runtime/home";
export interface BuildStub {
    /** The specifiers, as the source writes them, that bundle as the stub. */
    readonly match: RegExp;
    /** Said in the stub's error: `<specifier> is not bundled into the compiled eris binary (<reason>)`. */
    readonly reason: string;
}
/** The identity fields (`releaseRepo`, `versionExtra`, `docsBase`) are the
 *  distribution's, each this repository's when absent (`DistributionIdentity`). */
export interface BuildOptions extends DistributionIdentity {
    /** The module that composes the distribution's CLI and calls `runProgram`. */
    readonly entry: string;
    /** The distribution's root; the paths below are relative to it. Default: the
     *  nearest directory at or above the entry's that holds a package.json. */
    readonly root?: string;
    /** The plugins the entry composes after core's rows, composed here before bundling. */
    readonly plugins?: readonly ErisPlugin[];
    /** Files, and directories (every file under them), the binary carries as assets. */
    readonly assetRoots?: readonly string[];
    /** Where each doc the source names is looked for, in order. Default: the root, then this package. */
    readonly docRoots?: readonly string[];
    /** Roots whose `skills/<name>/` the binary carries, the first holding a name winning. Default: the root, then this package. */
    readonly skillRoots?: readonly string[];
    /** Directories (their .ts/.tsx files) and files hashed into the build id and
     *  scanned for docs. Default: src, ts and plugins where present, the entry,
     *  package.json and the lockfile. This package's own source is always added. */
    readonly sourceRoots?: readonly string[];
    readonly stubs?: readonly BuildStub[];
    /** The program imports or requires files that only its caller's machine has (a config file to
     *  evaluate, say). A binary compiled ahead of time refuses to run them unless this is true; it is
     *  then slightly larger and slower. Bytecode always can. Default: false. */
    readonly codeFromDisk?: boolean;
    /** Default: `<root>/dist/eris-<os>-<arch>`, for the target. */
    readonly outfile?: string;
    /** A bun compile target (`bun-linux-x64`); the host's when absent. */
    readonly target?: Bun.Build.CompileTarget;
    /** A release tag: prefixed to the build id and reported by `eris --version`
     *  (an untagged build reports `dev`). */
    readonly tag?: string;
}
export interface BuildResult {
    outfile: string;
    buildId: string;
    assets: number;
    releaseRepo: string;
    /** True when the binary is machine code, false when it is bytecode. */
    aot: boolean;
}
/** Each `docs/*.md` the source's code names (not its comments, not `docs/dev/`), from the first doc root that has it. */
export declare function namedDocs(sources: readonly {
    abs: string;
}[], docRoots: readonly string[]): Record<string, string>;
export declare function build(opts: BuildOptions): Promise<BuildResult>;
