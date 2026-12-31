/**
 * config.ts — `eris/config`: the types of an `eris.config.ts`.
 *
 *   import { defineConfig } from "@sibylline-labs/eris/config";
 *   export default defineConfig({ service: "orders", repo: { org: "01K..." } });
 *
 * They serve the author's editor and `tsc`. eris itself reads the file as text and never runs it
 * (src/runtime/eris-config.ts), so every value is a literal.
 *
 * It holds how a repo is operated. What the code owns, calls and exposes belongs in `pragma.ts`.
 */
export type DeployTarget = "gke" | "cloudflare-worker" | "local";
/** One environment this service deploys to. */
export interface EnvConfig {
    readonly target?: DeployTarget;
    readonly project?: string;
    readonly bucket?: string;
    readonly namespace?: string;
    readonly fleet_membership?: string;
    readonly wrangler_env?: string;
    readonly wrangler_config?: string;
    /** The Cloudflare account, 32 lowercase hex characters. */
    readonly account_id?: string;
    readonly secret_names?: "key" | "service-prefixed";
    /** The `<prefix>` of a service-prefixed secret name; the service's own name when absent. */
    readonly secret_prefix?: string;
    readonly terraform_stacks?: readonly string[];
    readonly logfire?: Readonly<Record<string, unknown>>;
}
/** One named gate of the local CI run: its command, or the command and the pattern its failures match. */
export type CiGate = string | {
    readonly run: string;
    readonly failures?: string;
};
export interface RepoConfig {
    /** The GitHub repository, `name` or `owner/name`. */
    readonly github?: string;
    /** The org this repo's commands act as: the id `eris whoami` prints. */
    readonly org?: string;
    /** Optional org for tracker and governance verbs when distinct from `repo.org`. */
    readonly tracker_org?: string;
    readonly linear_prefixes?: readonly string[];
    readonly frontend_roots?: readonly string[];
    readonly session_root?: string;
    readonly conventions?: Readonly<Record<string, unknown>>;
}
export interface ErisConfig {
    readonly kind?: "root" | "leaf";
    readonly service?: string;
    readonly repo?: RepoConfig;
    readonly envs?: Readonly<Record<string, EnvConfig>>;
    /** How the service runs on a developer's machine. */
    readonly runtime?: {
        readonly command: string;
        readonly port?: number;
        readonly health?: string;
    };
    readonly ci?: {
        readonly local?: {
            readonly command: string;
            readonly gates?: Readonly<Record<string, CiGate>>;
        };
    };
    /** Repo-relative JSON baselines that may only shrink (docs/GATE.md#ratchets). */
    readonly ratchets?: readonly string[];
    readonly socrates?: {
        /** The enrolled project this repo belongs to: its Linear name or id. */
        readonly project?: string;
        /** The kinds of surface this repo ships, such as `docs`, `dash` or `mcp`; at most 50. */
        readonly surfaces?: readonly string[];
        readonly policy?: Readonly<Record<string, unknown>>;
    };
    /** The source this file's directory answers for. */
    readonly discover?: {
        readonly language: "python" | "typescript";
        readonly paths?: readonly string[];
        readonly reads?: readonly string[];
        readonly exclude?: readonly string[];
    };
    /** Config keys by env-var name, for a distribution that manages them. */
    readonly keys?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    readonly overrides?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    readonly excludes?: readonly string[];
    readonly ungoverned?: ReadonlyArray<{
        readonly key: string;
        readonly reason: string;
    }>;
    readonly recipes?: Readonly<Record<string, {
        readonly argv: readonly string[];
        readonly keys: Readonly<Record<string, unknown>> | readonly string[];
    }>>;
    readonly olympus?: {
        readonly url?: string;
        readonly source?: string;
    };
    readonly infra?: Readonly<Record<string, unknown>>;
    readonly signer?: Readonly<Record<string, unknown>>;
    readonly eoa?: Readonly<Record<string, unknown>>;
    readonly workers?: Readonly<Record<string, unknown>>;
}
/** Names the config's type for the editor. Returns it unchanged. */
export declare const defineConfig: (config: ErisConfig) => ErisConfig;
