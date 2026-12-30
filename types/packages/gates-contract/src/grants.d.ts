/**
 * grants.ts — the grants a gate receipt may carry in `authorized`, and when each one holds.
 *
 *   - a human grant: prose naming the request behind it (`'<name> asked: <request>'`), recorded as
 *     given; no CLI can see the prompt it came from, so it is trusted as written;
 *   - `doctrine:<posture>`: a skip the active posture pre-authorizes by turning the gate `off`,
 *     re-checked against the doctrine file each time it is read;
 *   - `repo:no-eris-yaml`: the `define-future` skip in a git repo with no root `eris.yaml`.
 *
 * Invariants:
 *  - A grant that reads as a doctrine or repo grant by its first word, in any case, wrapper or
 *    spelling, is never a human grant: it is the exact machine grant, or it is refused.
 *  - `eris gate skip` asks `doctrineSkipBlocker` at write time and `eris gate check` at read time, so a
 *    doctrine skip counts only while the posture still bears it out.
 */
import type { DoctrineRead, Posture } from "./file";
/** The `doctrine:` grant prefix: a skip pre-authorized by a posture, checked against the doctrine file. */
export declare const DOCTRINE_GRANT = "doctrine:";
/** The deep-profile target-graph stage, which has a subject only in repos with a root `eris.yaml`. */
export declare const DEFINE_FUTURE_GATE = "define-future";
/** The pre-authorized skip grant for `define-future` when the target git repo has no root `eris.yaml`. */
export declare const NO_ERIS_YAML_GRANT = "repo:no-eris-yaml";
/** Whether a grant claims doctrine authority by its first word, well-formed or not (`doctrines:`, `“Doctrine`). */
export declare function doctrineShaped(grant: string): boolean;
/** Whether a grant claims repository pre-authorization (`repo:`, `repo_`, `Repo `), well-formed or not. */
export declare function repoGrantShaped(grant: string): boolean;
/** Whether a grant has no visible text: empty, or only whitespace, format (`U+200B`, `U+FEFF`) and control characters. */
export declare function isBlankGrant(grant: string): boolean;
/** A human grant: set, not blank, and neither a doctrine nor a repo grant in any spelling. */
export declare function isHumanGrant(grant: string | undefined): grant is string;
/** The posture a well-formed `doctrine:<posture>` grant names (one non-space token), else null. */
export declare function doctrineGrantPosture(grant: string): string | null;
/**
 * Why `repo:no-eris-yaml` does not pre-authorize skipping `gate` over the git checkouts `roots`, or
 * null when it does: the gate is `define-future`, a checkout resolved, and none has a root manifest
 * (`eris.config.ts` or `eris.yaml`).
 */
export declare function noErisYamlSkipBlocker(roots: ReadonlyArray<string>, gate: string): string | null;
/** The actor a doctrine skip is recorded under: `doctrine:<slug>@<12 hex of its policy block>`. */
export declare function doctrineActor(p: Pick<Posture, "slug" | "policy_sha256">): string;
/**
 * Why `doctrine:<posture>` does not pre-authorize skipping `gate` under `read`, or null when it does:
 * the file parses, has that posture, it is the active one (when `active:` is set), and its policy
 * turns the gate off.
 */
export declare function doctrineSkipBlocker(read: DoctrineRead | null, posture: string, gate: string): string | null;
