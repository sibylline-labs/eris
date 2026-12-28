/**
 * repo-bootstrap.ts — which parts of the guardrail set an agent loop relies on a checkout lacks: an
 * agent guide, structural lint (ast-grep), a lint config, the surface registry and a ratchet. A repo
 * with none of them gives a feature loop nothing to be checked against.
 *
 * Invariants:
 *  - files are read at `root` alone, the repo's own root: nothing above or below it stands in;
 *  - a part counts as present only when it was read as present: an `eris.yaml` that cannot be read
 *    or parsed declares no ratchet;
 *  - presence is all that is judged: what a config turns on (type-aware rules, say) is not read.
 */
import * as Effect from "effect/Effect";
/** The missing parts of the repo at `root`, each named with the file that supplies it, in a fixed order; empty when none is missing. */
export declare const missingBootstrap: (root: string) => Effect.Effect<string[], never, never>;
