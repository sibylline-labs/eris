/**
 * exclude.ts — keep a `--project` install's links out of git.
 *
 * Each linked path is appended, once, to the repository's `info/exclude` (shared by every worktree
 * of the clone, and never committed), so a project install leaves `git status` as it found it
 * without editing a tracked `.gitignore`.
 */
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
/** Append each of `paths` (absolute, under `repo`) to the exclude file unless already listed. */
export declare function excludeFromGit(repo: string, paths: readonly string[]): Effect.Effect<void, ErisError>;
