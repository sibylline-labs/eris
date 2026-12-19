/**
 * update.ts — `eris update`: say how to get the latest release. eris ships as
 * an npm package, run by bun (docs/UPDATE.md), so there is nothing to replace in
 * place: the package manager that installed it is what updates it. The verb
 * reads nothing and fetches nothing; it prints the commands and exits 0.
 *
 * `--output json` prints `{current, commands}`: this build's version (`dev` in
 * a checkout) and the same commands, in the same order.
 *
 * A distribution that publishes compiled binaries swaps in the in-place verb,
 * `RELEASE_UPDATE` (./update/opt-in.ts).
 */
import type { VerbHandler } from "../../main";
/** The package's npm name: what every command below installs or runs. */
export declare const PACKAGE = "@sibylline-labs/eris";
/** How to get the latest release, in the order they are printed. */
export declare const UPDATE_COMMANDS: readonly string[];
export declare const runUpdate: VerbHandler;
