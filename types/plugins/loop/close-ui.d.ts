/**
 * close-ui.ts — `eris loop close-ui [<ref>] [--dry-run]`: close detachable Rex TUI panes for
 * server-backed loop runtimes (`LoopRuntime.defaultHeadless === true`) without stopping their
 * underlying server sessions, without closing PTY-hosted loops (`claude`), and without touching
 * unrelated Rex sessions (such as TPM panes).
 *
 * Invariants:
 *  - only sessions indexed in `~/.eris/loop/rex/sessions/` whose runtime is registered with
 *    `defaultHeadless: true` are detachable; PTY-hosted `claude` loops and unknown runtimes are
 *    skipped in bulk mode (counted in `skipped_pty`) and refused (`loop-usage`, exit 2) when named
 *    explicitly by `<ref>`;
 *  - closing a detachable pane runs `rex block close` without `ctrl+c` (`interrupt: false`) and
 *    never calls `rt.stop()`, so the server-side session continues undisturbed;
 *  - on success, the Rex index record is removed and any `rex`/`multiplexer` coordinates on a
 *    bound local claim ledger entry are cleared (`clearClaimRex`), so Workbench's claim guard
 *    never mistakes the closed pane for a dead loop and `eris loop open <ref>` can re-attach on
 *    demand;
 *  - when a `rex block close` fails, the index record is kept for retry and `failed > 0` makes the
 *    verb exit 1 (`loop-launch-failed`) after printing the lines that did close;
 *  - with an empty Rex index in bulk mode, no `rex` process is spawned; `--dry-run` mutates nothing.
 */
import type { Run } from "./deps";
export interface CloseUiInput {
    readonly ref: string | undefined;
    readonly dryRun: boolean;
}
export interface CloseUiResult {
    readonly lines: ReadonlyArray<string>;
    readonly failed: number;
}
/** Close detachable loop TUI panes (one `<ref>`, or all indexed detachable loop panes when omitted). */
export declare function closeUiLoops(run: Run, input: CloseUiInput): Promise<CloseUiResult>;
