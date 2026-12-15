/**
 * checkout.ts — the org's skills checkout at `~/.eris/skills/<orgId>/`.
 *
 * The repository is the org's Gates `skills_repo` (blank: `sibylline-labs/harness`), fetched with the
 * user's own `git` and credentials: no eris token ever reaches git, so a private fork installs for
 * anyone who can clone it. The checkout is a managed cache: a rerun fetches and resets it to the
 * remote's default branch, and refuses a checkout carrying local edits rather than discard them.
 */
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import type { GatesSettings } from "../../packages/gates-contract/src/index";
import { type GitCtx } from "../../src/cli/gateway";
export declare const DEFAULT_SKILLS_REPO = "sibylline-labs/harness";
/** The `owner/repo` an org installs: its setting, else the public template. */
export declare const skillsRepo: (settings: GatesSettings) => string;
/** `~/.eris/skills`, the root every org's checkout and the `$HOME` binding live under. */
export declare const skillsRoot: (home: string) => string;
export declare const checkoutDir: (home: string, org: string) => string;
/** The clone URL for `repo`. `ERIS_SKILLS_REMOTE_BASE` replaces `https://github.com/` (a mirror, or a test's bare repos). */
export declare function remoteUrl(repo: string, env: Readonly<Record<string, string | undefined>>): string;
/** Clone `url` into `dir`, or bring an existing checkout to the remote's default branch. Returns the checked-out commit. */
export declare function syncCheckout(g: GitCtx, dir: string, url: string): Effect.Effect<string, ErisError>;
