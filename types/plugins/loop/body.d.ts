/**
 * body.ts — a loop's body, read only from the org's pulled, verified policy tree:
 * `<tree>/loops/<slug>.md`. A loop the tree does not carry is refused (`loop-unknown`); loops are
 * authored in the org's Gates settings, never on this machine.
 *
 * Invariants:
 *  - the slug is one the tree's manifest names (the tree was verified against it), and the file
 *    resolves inside the tree's `loops/` (no link out of it);
 *  - the body is at most `BODY_MAX_BYTES`, valid UTF-8, holds no NUL byte, and is not blank.
 */
import type { LoopTree } from "./index";
/** The body of loop `slug` from the org's verified tree. */
export declare function readLoopBody(tree: LoopTree, slug: string): string;
