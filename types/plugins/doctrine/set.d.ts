/**
 * set.ts — `eris doctrine set <posture> --reason <why> --file <path>`: switch the active posture in a
 * doctrine file, append the attributed change to `<doctrine-dir>/doctrine-history.jsonl`, snapshot both
 * postures, and have the gateway write the tracker comment on every impacted open issue
 * (POST /v1/gates/doctrine-comments): `Doctrine changed: A → B · by <actor> · reason: …`, then one
 * `- <sentence>` line per effect. A flip within ten minutes of the last coalesces into that comment.
 *
 * eris holds no tracker credential: the gateway reads the issue and writes the comment, so this file
 * frames the request and decides which issues are impacted.
 *
 * The caller's text and every posture's name pass the outbound secret scan (`secretFailure`) before the
 * first write or request, so a refusal leaves the doctrine file, the history and every issue as they were.
 */
import { type ContractFailure, type ControlEffect, type DoctrineCommentWritten, type DoctrineRead, type Outcome, type Posture, type PostureSnapshot, type Profile } from "../../packages/gates-contract/src/index";
import { type VerbContext } from "../../src/cli/plugin";
import { type PullDeps } from "./pull";
/** Flips within 10 minutes coalesce into one comment per issue. */
export declare const DOCTRINE_COALESCE_WINDOW_MS: number;
export declare const SET_USAGE: string;
/**
 * The refusal when a string in `text` holds a secret, or null: each place, named by its key or dotted path,
 * and the rules that matched, never the match. `push` and `settings set` run it on what they save.
 */
export declare function secretFailure(text: Readonly<Record<string, unknown>>): ContractFailure | null;
/** Replace the `active:` line before the first `## ` heading, or prepend one, leaving every posture section verbatim. */
export declare function setActiveDoctrineText(text: string, slug: string): string;
/** A posture's `## <slug>` section as a snapshot the gateway stores; a section holding a credential-shaped string, or over the cap, falls back to its heading and name. */
export declare function snapshotPosture(p: Posture): PostureSnapshot;
/** The doctrine-change comment: a header line, then one sentence per effect. */
export declare function renderDoctrineChangeComment(input: {
    readonly from: Posture;
    readonly fromSha: string;
    readonly via?: {
        readonly posture: Posture;
        readonly sha: string;
    } | undefined;
    readonly to: Posture;
    readonly toSha: string;
    readonly actor: string;
    readonly reasons: ReadonlyArray<string>;
    readonly effects: ReadonlyArray<ControlEffect>;
}): string;
/** The policy hash (and posture, when `read` holds it) the latest gate receipt on `issue` was recorded under. */
export declare function latestReceiptPolicy(records: ReadonlyArray<{
    readonly createdAt: string;
    readonly version: "v1" | "v2";
    readonly payload: unknown;
}>, issue: string, read: DoctrineRead): {
    readonly policyHash: string;
    readonly posture: Posture | undefined;
} | null;
export interface SetInput {
    readonly file: string;
    readonly posture: string;
    readonly reason: string;
    readonly actor: string;
    readonly profiles: Readonly<Record<string, Profile>>;
    readonly issues: ReadonlyArray<string>;
    readonly now: Date;
}
/** Switch `active:` in `input.file`, record the change, and comment (or coalesce) on every impacted open issue. */
export declare function setDoctrine(ctx: VerbContext, deps: PullDeps, input: SetInput): Promise<Outcome<ReadonlyArray<DoctrineCommentWritten>>>;
/** `eris doctrine set`. */
export declare function runSet(args: string[], ctx: VerbContext, deps?: PullDeps, profilesDefault?: () => Promise<string | undefined>): Promise<number>;
