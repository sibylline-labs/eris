/**
 * stack.ts — `eris loop launch --stack-on <PR>`: resolve the open pull request a loop stacks on, in the
 * target repo, so the loop branches from its head and opens its own PR against that head.
 *
 * Invariants:
 *  - the PR is read with `gh pr view` in `--cwd` through `runChild` (deadline, scrubbed env), before
 *    the live check and the claim, so every refusal claims and spawns nothing;
 *  - only an open, same-repository PR is stacked on: a merged or closed one has no head to build on,
 *    and a fork's head is not on origin;
 *  - every refusal is `loop-stack-on-unresolved` (exit 2), save a malformed operand (`loop-usage`).
 */

import { block, stop, usage } from "./failure";
import { childDetail, type Run, runChild, which } from "./deps";

/** The PR a loop stacks on. */
export interface StackOn {
  readonly pr: number;
  readonly head: string;
  readonly base: string;
  readonly url: string;
}

const PR_RE = /^#?([1-9][0-9]{0,9})$/;
/** A branch name gh can return that is safe to quote in a one-line prompt. */
const REF_RE = /^[A-Za-z0-9._/@+-]{1,255}$/;

/** `--stack-on`'s PR number: `123` or `#123`; anything else is `loop-usage`. */
export function normaliseStackOn(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const m = PR_RE.exec(raw.trim());
  if (m === null) usage(`--stack-on ${JSON.stringify(raw)} must be a pull request number (123 or #123) in the --cwd repo`);
  return Number(m[1]);
}

const unresolved = (what: string, fix: string): never => stop(block("loop-stack-on-unresolved", what, fix, 2));

/** The open PR `pr` names in `cwd`'s repo, or a `loop-stack-on-unresolved` refusal. */
export async function resolveStackOn(run: Run, pr: number, cwd: string): Promise<StackOn> {
  if (which("gh", run.env) === null) unresolved(`--stack-on #${pr} needs the gh CLI, and gh is not on PATH`, "Install gh and run 'gh auth login', or launch without --stack-on.");
  const r = await runChild(run, ["gh", "pr", "view", String(pr), "--json", "number,state,headRefName,baseRefName,url,isCrossRepository"], { cwd });
  if (r.kind === "failed") return unresolved(`gh pr view ${pr} ${r.why}`, "Re-run once gh can reach GitHub, or launch without --stack-on.");
  if (r.code !== 0) return unresolved(`gh pr view ${pr} exited ${r.code}: ${childDetail(r)}`, "Check the PR number names a PR in the --cwd repo and that 'gh auth status' passes.");
  let v: { number?: unknown; state?: unknown; headRefName?: unknown; baseRefName?: unknown; url?: unknown; isCrossRepository?: unknown };
  try {
    v = JSON.parse(r.stdout) as typeof v;
  } catch {
    return unresolved(`gh pr view ${pr} printed no JSON`, "Upgrade gh, then re-run.");
  }
  const { state, headRefName: head, baseRefName: base, url } = v;
  if (typeof head !== "string" || typeof base !== "string" || typeof url !== "string" || !REF_RE.test(head) || !REF_RE.test(base)) {
    return unresolved(`gh pr view ${pr} named no usable head and base branch`, "Upgrade gh, then re-run.");
  }
  if (state !== "OPEN") {
    return unresolved(`#${pr} is ${String(state).toLowerCase()}, not open, so there is no head to stack on`, `Launch without --stack-on${state === "MERGED" ? `: its work is on ${base} already` : ""}.`);
  }
  if (v.isCrossRepository === true) return unresolved(`#${pr} comes from a fork, so its head ${head} is not on origin`, "Stack on a PR whose branch is in this repo, or launch without --stack-on.");
  return { pr, head, base, url };
}

/** The header line that tells a loop how to stack its branch and PR. */
export const stackLine = (s: StackOn): string =>
  `Stack on: #${s.pr} ${s.url} — branch from origin/${s.head}, open your PR with \`gh pr create --base ${s.head}\`, and write "Stacked on #${s.pr}" in its body; once #${s.pr} merges, retarget your PR to ${s.base} if GitHub has not already, and merge origin/${s.base} into your branch only if the PR is not mergeable or still shows #${s.pr}'s changes (never rebase or force-push after recording a gate receipt).`;
