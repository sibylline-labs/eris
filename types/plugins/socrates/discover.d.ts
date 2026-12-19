/**
 * discover.ts — `eris socrates discover`, loaded only when `eris socrates
 * discover` dispatches (./submit.ts routes the group).
 *
 * Lists the candidate sources in the git repo holding the working directory
 * that come after its processed-source cursor. A source is a first-parent
 * commit of HEAD: a merged PR is one, and the plans, retros and notes a repo
 * keeps arrive through them. The cursor is one commit per repo, kept in
 * `~/.eris/socrates/cursors.json`; `--advance <rev>` moves it once the listed
 * sources are processed.
 *
 * Invariants:
 *   - Listing never writes the cursor, `--since` included: a targeted run
 *     never advances it. The same repo state and cursor print the same bytes.
 *   - The cursor moves only by `--advance`, only to a commit HEAD contains, and
 *     never back past the stored one while that one still resolves.
 *   - Over `--limit` after a cursor, the oldest sources are listed, so list,
 *     advance to the last one, list again walks the range without a gap. With
 *     no cursor the newest `--limit` are the window, and older history is
 *     named in a WARN and `truncated`, never skipped silently.
 *   - A line of `git log` output is a source only when it opens with a sha, so
 *     a user's git config (signature lines) cannot add one.
 *   - The file is replaced whole (tmp + rename), never written in place. Two
 *     concurrent advances can lose one write; every loss leaves a cursor older
 *     or absent, so a later run re-lists sources and never skips one.
 *   - Every `git` call goes through the SDK's subprocess adapter with a
 *     deadline, one at a time.
 *   - A remote url's credentials never reach the cursor file or the output.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
/** WARN lines this module prints; each has a docs/ERRORS.md heading. */
export type DiscoverWarnSlug = "socrates-discover-truncated";
export declare const DISCOVER_USAGE = "Usage: eris socrates discover [--since <rev>] [--limit <n>]\n       eris socrates discover --advance <rev>\n\nList the commits on HEAD's first-parent line, in the git repo holding this\ndirectory, that come after the processed-source cursor, oldest first:\n'<sha> <date> <subject>', one per line. Nothing new prints nothing. Listing\nnever moves the cursor, so a re-run with no new commits prints the same lines.\n--output json prints {repo, cursor, head, sources: [{kind, sha, committed_at,\nsubject}], truncated}.\n\n  --since <rev>    list after this commit instead of the cursor; the cursor\n                   is left where it is\n  --limit <n>      at most n sources, 1-500 (default 50). Over it, the oldest\n                   are listed and a WARN says so: advance, then list again\n  --advance <rev>  move the cursor forward to this commit once its sources\n                   are processed, and print it. --output json prints\n                   {repo, cursor}\n\nWith no cursor yet, the last <limit> commits are listed, and a WARN says when\nhistory goes back further. The cursor is kept per repo in\n~/.eris/socrates/cursors.json.\n";
export declare function runDiscover(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
