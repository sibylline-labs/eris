/**
 * version.ts — `eris --version`: what this build is.
 *
 *   eris v0.2.0 (sibylline-labs/eris)
 *   <the line a distribution added, if any>
 *
 * `--output json` prints the same facts as one record:
 * `{version, release_repo, build_id, extra}`. `version` is the tag the build was
 * given (`dev` for an untagged build and for a checkout), `release_repo` the
 * repository `eris update` reads releases from, `build_id` the compiled
 * binary's id (null in a checkout) and `extra` the distribution's line (null
 * when it adds none). All four are baked at build time (src/build.ts); a run
 * from source reports the identity its entry handed `runProgram` (`identity()`,
 * src/runtime/home.ts). Nothing here reads a file, the network or the
 * environment, so it answers in a binary whose asset home cannot be written.
 */
import type { VerbHandler } from "../../main";
export declare const runVersion: VerbHandler;
