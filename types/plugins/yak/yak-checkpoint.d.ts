/**
 * yak-checkpoint.ts — `eris yak checkpoint <id> --stage <stage> --note <text>`:
 * record where a vendor report stands over `POST /v1/yaks/vendor-reports/:id/checkpoints`,
 * so the org that filed it reads the progress with `eris yak status <id>`.
 * Loaded only when it dispatches (the manifest is ./index.ts).
 *
 * Invariants:
 *   - Authorisation is the server's: only the vendor's own org may post a
 *     checkpoint, anyone else is answered 403 `vendor_operator_required`.
 *   - A checkpoint the server would refuse is refused here first, with nothing
 *     sent: a stage outside the seven, a note outside 1..500 characters, an
 *     over-long release, command or reason, `fixed` without its release and
 *     command, `wont-fix` without its reason.
 *   - The body carries only the keys given; an absent flag is never sent as null.
 *   - The id is validated before it enters the path, and the request goes only
 *     to the url and bearer `resolveEndpoint` returns for the selected org.
 *   - A replay is an answer, exit 0, and says it was already recorded.
 *   - Every failure is the failure block on stderr, nothing on stdout, exit 1.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type AdminDeps } from "./yak-admin";
export type YakCheckpointSlug = "yak-checkpoint-invalid" | "vendor-operator-required" | "yak-checkpoint-unavailable";
export declare const CHECKPOINT_STAGES: readonly ["triaged", "fix-started", "pr-open", "merged", "released", "fixed", "wont-fix"];
export declare function runCheckpoint(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<number>;
