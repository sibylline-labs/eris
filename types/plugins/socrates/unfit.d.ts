/**
 * unfit.ts — the evidence `eris socrates submit --unfit --evidence-file` sends with its hypothesis.
 *
 * Invariants:
 *   - The file (or stdin, for `-`) is read whole and decoded through the contract's
 *     `SocratesUnfitEvidenceList`: a JSON array of at most five `{kind, provenance, content}`
 *     entries. Anything else is refused (`socrates-evidence-file-invalid`) before a request is made.
 *   - A terminal on stdin is refused rather than waited on: a forgotten pipe fails at once.
 *   - Nothing is scanned here. The caller runs every entry's text through `eris/outbound-scan`
 *     before it leaves the machine.
 */
import type { VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
import { type SocratesUnfitEvidence } from "./socrates-contract.v1";
/** The evidence entries in `path` (`-` is stdin), as the contract decodes them. */
export declare function readEvidenceFile(ctx: VerbContext, deps: SocratesDeps, path: string): Promise<readonly SocratesUnfitEvidence[]>;
