/**
 * usage.ts — bare `eris`, `eris -h` and `eris --help`: the top-level usage (the
 * former Bash entrypoint's `_eris_usage`).
 *
 * A composed build lists each plugin group after the built-in commands, a
 * locked one marked, every summary in one column (src/cli/compose.ts). The `--output` paragraph names every
 * json surface of the composed CLI, plugin rows included;
 * tests/cli-router.test.ts holds it against the `json` rows. A build whose bare
 * program is a distribution's menu says so in the last line.
 */
import { type CliContext } from "../../main";
import { type Session } from "../compose";
/** The top-level usage of one session's composed CLI. */
export declare function usageText(session: Session): string;
/** This build's top-level usage (core plus plugins/index.ts), default entitlements. */
export declare const erisUsage: () => string;
export declare function runUsage(_args: string[], ctx: CliContext & {
    session?: Session;
}): Promise<number>;
