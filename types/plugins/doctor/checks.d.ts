/**
 * checks.ts — the check definitions for `eris doctor`:
 *   - `usage.*` (scope: `"usage"`): offline AI-agent quota, prompt, context,
 *     thrash, and project scaffolding checks over local Claude transcripts.
 *   - `install.*` (scope: `"machine"`): env overrides and `~/.eris/yaks.json`
 *     permissions (quietly local-only when the user has never signed in).
 *   - `loop.capacity` (scope: `"machine"`): this machine's loops against its cap, and each Rex host's.
 *   - `identity.*`, `bus.*` & `repo.*` (scope: `"org"` | `"repo"`): run only when
 *     signed in or inside an `eris.yaml` repo.
 */
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { ErisError } from "@sibylline-labs/hera/cli";
import { type OrgId } from "@sibylline-labs/hera/core";
import { type CredentialOutcome, type RunResult, type UpdateStatus, type YaksFileConfig } from "../../src/cli/gateway";
import { type UsageDigest } from "./usage";
export type Scope = "usage" | "machine" | "org" | "repo";
export type Status = "pass" | "warn" | "fail";
export interface NeedsInput {
    readonly action: string;
    readonly link?: string;
}
export interface Finding {
    readonly status: Status;
    readonly summary: string;
    readonly evidence: readonly string[];
    readonly fix?: string;
    readonly needsInput?: NeedsInput;
    readonly repairable?: true;
}
export interface FileStat {
    readonly mode: number;
    readonly isSymlink: boolean;
}
export interface OrgRef {
    readonly id: OrgId;
    readonly isDefault: boolean;
}
export interface WhoamiInfo {
    readonly orgId: OrgId;
    readonly role?: string;
}
export interface OrgFacts extends OrgRef {
    readonly whoami: Result.Result<WhoamiInfo, string>;
}
export interface DoctorDeps {
    readonly runVerb: (argv: readonly string[], opts: {
        readonly env: Record<string, string | undefined>;
        readonly timeoutMs: number;
        readonly cwd?: string;
    }) => Promise<RunResult>;
    readonly stat: (path: string) => FileStat | null;
    readonly chmod: (path: string, mode: number) => void;
    readonly yaks: () => CredentialOutcome<YaksFileConfig, "yak-config-permissive" | "yak-config-malformed">;
    readonly usage: () => UsageDigest;
    /** The update status of this build, looked up when the cache is stale. */
    readonly update: () => Promise<UpdateStatus>;
    readonly now: () => Date;
    readonly home: string;
    readonly cwd: string;
    readonly env: Readonly<Record<string, string | undefined>>;
}
export interface CheckCtx {
    readonly deps: DoctorDeps;
    readonly org: OrgFacts | null;
}
export interface Repair {
    readonly describe: (finding: Finding) => string;
    readonly apply: (c: CheckCtx) => Effect.Effect<void, ErisError>;
}
export interface Check {
    readonly id: string;
    readonly surface: string;
    readonly scope: Scope;
    readonly run: (c: CheckCtx) => Effect.Effect<Finding>;
    readonly repair?: Repair;
}
export declare const SIGN_IN_URL = "https://dash.sibylline.group/device";
/** The orgs `~/.eris/yaks.json` signs this machine in to, default first. */
export declare function signedInOrgs(deps: DoctorDeps): OrgRef[];
export declare const USAGE_CHECKS: readonly Check[];
export declare const INFRA_CHECKS: readonly Check[];
export declare const ALL_CHECKS: readonly Check[];
