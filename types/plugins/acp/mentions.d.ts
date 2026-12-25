/**
 * mentions.ts — turns the Linear issue keys an agent writes into plain Linear URLs, which Linear's agent
 * UI renders as clickable issue chips; a key left in backticks renders as a grey code span.
 *
 * Invariants:
 *  - nothing is rewritten until the session's workspace slug is known from a Linear URL in the prompt;
 *  - text inside a fenced code block is never touched, and a key inside a longer inline code span
 *    (`git switch ABC-1`) is left as written: only a span that is exactly one key becomes a URL;
 *  - a key that is already part of a URL or a markdown link, or whose prefix is a standard that is not a
 *    team (`UTF-8`, `SHA-256`), is left as written;
 *  - the rewriter holds back only the unfinished tail of the line it is in, so a key split across two
 *    streamed chunks is rewritten whole and no text is lost or reordered.
 */
/** The workspace slug a prompt's Linear URLs name, or undefined. */
export declare function workspaceIn(text: string): string | undefined;
export declare class LinearMentions {
    private held;
    private fenced;
    private slug;
    /** True once a workspace is known: the rewriter has something to do. */
    get active(): boolean;
    setWorkspace(slug: string | undefined): void;
    /** `text` rewritten up to its last settled point; the unfinished tail waits for the next push or `flush`. */
    push(text: string): string;
    /** What was held when the message ended. */
    flush(): string;
    private lines;
    private url;
    private rewrite;
}
