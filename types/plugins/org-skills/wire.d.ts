/**
 * wire.ts — link an org's skills checkout into the places coding agents read.
 *
 * | Checkout                   | `$HOME` install                                     | `--project` install         |
 * |----------------------------|-----------------------------------------------------|-----------------------------|
 * | `skills/<n>/` (a SKILL.md) | `~/.agents/skills/<n>`, `~/.claude/skills/<n>`      | `.claude/skills/<n>`        |
 * | `agents/<n>.md`            | `~/.claude/agents/<n>.md`                           | `.claude/agents/<n>.md`     |
 * | `rules/<n>.md`             | `~/.claude/rules/<n>.md`                            | `.claude/rules/<n>.md`      |
 * | `rules/playbooks/<n>.md`   | `~/.claude/rule-playbooks/<n>.md`                   | `.claude/rule-playbooks/…`  |
 * | `opencode/<path>`          | `~/.config/opencode/<path>`                         | `.opencode/<path>`          |
 *
 * OpenCode also reads `~/.agents/skills` and `~/.claude/skills`, so skills get no third link.
 * Playbooks sit outside `rules/` because every file under a rules directory loads into each session.
 *
 * A target that is absent is linked. One already pointing at its source is left alone. A link this
 * binding made earlier (this org's, or the old org's on `--switch-global`) is replaced. Anything
 * else is moved aside into `~/.eris/skills/backups/<stamp>/` first and recorded in the binding.
 * Every change is journalled; when a later step fails, the journal is undone in reverse, so a failed
 * install leaves the targets as they were.
 */
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import type { Binding } from "./binding";
export interface Link {
    readonly source: string;
    readonly target: string;
}
export type Scope = {
    readonly kind: "home";
    readonly home: string;
} | {
    readonly kind: "project";
    readonly repo: string;
};
/** Every link `checkout` asks for under `scope`, sorted by target. */
export declare function desiredLinks(checkout: string, scope: Scope): Effect.Effect<Link[], ErisError>;
export type Action = "linked" | "unchanged" | "replaced" | "moved-aside" | "removed";
export interface Outcome {
    readonly target: string;
    readonly source: string | null;
    readonly action: Action;
}
export interface WireResult {
    readonly outcomes: readonly Outcome[];
    readonly binding: Binding;
    /** Undo every change, newest first. */
    readonly rollback: () => void;
}
/**
 * Reconcile the targets with `want`: link, replace or move aside, then remove the previous binding's
 * links that are no longer wanted. On a throw, everything already done is undone before it rethrows.
 */
export declare function wire(want: readonly Link[], previous: Binding | null, next: Binding, backupDir: string): Effect.Effect<WireResult, ErisError>;
