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

import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import type { Binding } from "./binding";

export interface Link {
  readonly source: string;
  readonly target: string;
}

export type Scope = { readonly kind: "home"; readonly home: string } | { readonly kind: "project"; readonly repo: string };

const files = (dir: string, keep: (name: string) => boolean): string[] =>
  existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith(".") && keep(n)).sort() : [];

const isFile = (p: string): boolean => statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;

function walk(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const name of files(join(dir, rel), () => true)) {
    const r = rel === "" ? name : join(rel, name);
    const st = statSync(join(dir, r), { throwIfNoEntry: false });
    if (st?.isDirectory()) out.push(...walk(dir, r));
    else if (st?.isFile()) out.push(r);
  }
  return out;
}

const occupied = (what: string) =>
  ErisError.precondition("org-skills-target-occupied", {
    what,
    fix: "Make the link targets (and ~/.eris/skills/) writable by you, then run 'eris org-skills install' again.",
    docs: "docs/ERRORS.md#org-skills-target-occupied",
  });

/** Every link `checkout` asks for under `scope`, sorted by target. */
export function desiredLinks(checkout: string, scope: Scope): Effect.Effect<Link[], ErisError> {
  return Effect.try({ try: () => linksOf(checkout, scope), catch: (e) => occupied(`cannot read the checkout ${checkout}: ${(e as Error).message}`) });
}

function linksOf(checkout: string, scope: Scope): Link[] {
  const base = scope.kind === "home" ? scope.home : scope.repo;
  const claude = join(base, ".claude");
  const links: Link[] = [];
  const add = (source: string, ...targets: string[]) => {
    for (const target of targets) links.push({ source, target });
  };
  for (const n of files(join(checkout, "skills"), (n) => isFile(join(checkout, "skills", n, "SKILL.md")))) {
    const src = join(checkout, "skills", n);
    if (scope.kind === "home") add(src, join(base, ".agents", "skills", n), join(claude, "skills", n));
    else add(src, join(claude, "skills", n));
  }
  for (const n of files(join(checkout, "agents"), (n) => n.endsWith(".md"))) add(join(checkout, "agents", n), join(claude, "agents", n));
  for (const n of files(join(checkout, "rules"), (n) => n.endsWith(".md") && isFile(join(checkout, "rules", n)))) add(join(checkout, "rules", n), join(claude, "rules", n));
  for (const n of files(join(checkout, "rules", "playbooks"), (n) => n.endsWith(".md"))) {
    add(join(checkout, "rules", "playbooks", n), join(claude, "rule-playbooks", n));
  }
  const opencode = scope.kind === "home" ? join(base, ".config", "opencode") : join(base, ".opencode");
  for (const rel of walk(join(checkout, "opencode"))) add(join(checkout, "opencode", rel), join(opencode, rel));
  return links.sort((a, b) => a.target.localeCompare(b.target));
}

export type Action = "linked" | "unchanged" | "replaced" | "moved-aside" | "removed";

export interface Outcome {
  readonly target: string;
  readonly source: string | null;
  readonly action: Action;
}

type Undo = () => void;

const pointsAt = (target: string): string | null => {
  try {
    return resolve(dirname(target), readlinkSync(target));
  } catch {
    return null;
  }
};

const exists = (p: string): boolean => lstatSync(p, { throwIfNoEntry: false }) !== undefined;

// stage the new entry beside the old one, then rename over it
function linkAtomically(source: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true });
  const tmp = join(dirname(target), `.${basename(target)}.eris-${process.pid}`);
  rmSync(tmp, { force: true });
  symlinkSync(source, tmp);
  renameSync(tmp, target);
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
export function wire(want: readonly Link[], previous: Binding | null, next: Binding, backupDir: string): Effect.Effect<WireResult, ErisError> {
  return Effect.try({
    try: () => reconcile(want, previous, next, backupDir),
    catch: (e) => occupied(`a link could not be made (${(e as Error).message}); every change this run made was undone`),
  });
}

function reconcile(want: readonly Link[], previous: Binding | null, next: Binding, backupDir: string): WireResult {
  const journal: Undo[] = [];
  const rollback = () => {
    for (const undo of journal.splice(0).reverse()) {
      try {
        undo();
      } catch {
        // best effort: keep undoing the rest
      }
    }
  };
  const outcomes: Outcome[] = [];
  const links: Record<string, string> = {};
  const backups: Record<string, string> = { ...previous?.backups, ...next.backups };
  const ours = previous?.links ?? {};
  try {
    for (const { source, target } of want) {
      links[target] = source;
      const st = lstatSync(target, { throwIfNoEntry: false });
      if (st === undefined) {
        linkAtomically(source, target);
        journal.push(() => rmSync(target, { force: true }));
        outcomes.push({ target, source, action: "linked" });
      } else if (st.isSymbolicLink() && pointsAt(target) === source) {
        outcomes.push({ target, source, action: "unchanged" });
      } else if (st.isSymbolicLink() && ours[target] !== undefined && pointsAt(target) === ours[target]) {
        const old = readlinkSync(target);
        linkAtomically(source, target);
        journal.push(() => linkAtomically(old, target));
        outcomes.push({ target, source, action: "replaced" });
      } else {
        const aside = join(backupDir, relative("/", target));
        mkdirSync(dirname(aside), { recursive: true });
        renameSync(target, aside);
        journal.push(() => renameSync(aside, target));
        linkAtomically(source, target);
        journal.push(() => rmSync(target, { force: true }));
        backups[target] = aside;
        outcomes.push({ target, source, action: "moved-aside" });
      }
    }
    for (const [target, source] of Object.entries(ours)) {
      if (links[target] !== undefined || !exists(target) || pointsAt(target) !== source) continue;
      const old = readlinkSync(target);
      rmSync(target, { force: true });
      journal.push(() => linkAtomically(old, target));
      const aside = backups[target];
      if (aside !== undefined && exists(aside)) {
        // The user's own file goes back where the link stood.
        renameSync(aside, target);
        journal.push(() => renameSync(target, aside));
        delete backups[target];
      }
      outcomes.push({ target, source: null, action: "removed" });
    }
  } catch (e) {
    rollback();
    throw e;
  }
  return { outcomes, binding: { ...next, links, backups }, rollback };
}
