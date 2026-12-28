/**
 * actor.ts — who recorded a receipt: the stable key kept in `receipt.actor` (`session:<id>`, a
 * `doctrine:` actor, or a human's email or handle) and the display metadata frozen beside it in
 * `actor_info` (a name, the runtime, the session's link).
 *
 * The default, with no `--actor`: the Claude Code session (`CLAUDE_CODE_SESSION_ID`), named from
 * `~/.claude` (its sessions and jobs records, else the transcript's last title); else the OpenCode
 * session (`OPENCODE_SESSION_ID`), named from its local database; else git's `user.email` and
 * `user.name`, then `$USER`. Every read is best effort: a name it cannot find falls back to a prefix of
 * the session id, never to a failure.
 */
import { type GateActor } from "../../packages/gates-contract/src/index";
import { type Git } from "./git";
export interface ResolvedActor {
    readonly actor: string;
    readonly actorInfo?: GateActor;
}
/** Resolved active runtime session from the environment, or `ambiguous` when both Claude and OpenCode session IDs are present without a single runtime marker. */
export type RuntimeSession = {
    readonly kind: "none";
} | {
    readonly kind: "ambiguous";
    readonly claudeId: string;
    readonly openCodeId: string;
} | {
    readonly kind: "claude";
    readonly id: string;
    readonly actor: string;
} | {
    readonly kind: "opencode";
    readonly id: string;
    readonly actor: string;
};
/** Determine which runtime session environment owns this process. */
export declare function detectRuntimeSession(env: Readonly<Record<string, string | undefined>>): RuntimeSession;
/** The active runtime session actor (`session:<id>`) from `CLAUDE_CODE_SESSION_ID` or `OPENCODE_SESSION_ID`, or undefined outside one (or when ambiguous). */
export declare function runtimeSessionActor(env: Readonly<Record<string, string | undefined>>): string | undefined;
/** The receipt's actor key and display metadata, from `--actor` or the environment. */
export declare function resolveActor(input: {
    readonly flag?: string | undefined;
    readonly g: Git;
    readonly cwd: string;
}): Promise<ResolvedActor>;
