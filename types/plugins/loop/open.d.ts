/**
 * open.ts — `eris loop open <ref>` (alias `attach`): focus a Rex loop's block on its server and
 * select its session and window in the connected Rex app, or attach a Rex window on demand for a
 * headless session whose runtime offers `attach`.
 *
 * Invariants:
 *  - a ref naming a legacy headless session with no attachable runtime is refused (`loop-usage`, exit 2);
 *  - a ref naming an attachable runtime session with no live Rex block (unattached, closed or exited)
 *    opens a Rex window on demand (`--multiplexer rex` rules), persists its coordinates, cleans up
 *    any prior exited block best-effort, and focuses/selects it in Rex.app; when a live Rex block
 *    already exists, `open` focuses and selects it without opening a duplicate;
 *  - a ref naming only a registered Workbench session opens a new Rex window at its checkout
 *    (workbench.ts); a ref naming a loop opens that loop, whatever else the ref names;
 *  - when a ref names several sessions, the single working one wins; two working or several
 *    finished matches refuse with `loop-session-ambiguous`;
 *  - both `rex focus` and `rex do session.select` run by immutable coordinates (`-S`, `session_id`,
 *    `window_id`, `block_id`), never by mutable label.
 */
import { type Run } from "./deps";
import { type RexCoords } from "./rex";
export interface Opened {
    readonly session: string;
    readonly name: string;
    readonly rex: RexCoords;
    /** The Rex host the loop runs on, when it is not this machine. */
    readonly host?: string;
}
/** Existing `raw` directory, else `fallback`. */
export declare function existingDir(raw: string | undefined, fallback: string): string;
/** `opened <ISSUE> → loop <slug> · <id> · <block_id>[ · on <host>]` for a loop session, else `opened <name|id> · <id> · <block_id>`. */
export declare const openReceipt: (r: Opened, legacyPrefixes: ReadonlyArray<string>) => string;
/** Focus the Rex block for `ref` and select its tab in the connected Rex app, or the one labelled `app` (attaching on demand when supported). */
export declare function openLoop(run: Run, ref: string | undefined, app?: string): Promise<Opened>;
