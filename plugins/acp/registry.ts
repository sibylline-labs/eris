/**
 * registry.ts — what `eris acp` records about each Workbench session for `eris loop`
 * (`~/.eris/workbench/sessions/`, src/runtime/workbench-sessions.ts), and the guard that keeps a
 * Workbench loop off an issue a loop already holds.
 *
 * Invariants:
 *  - a session is recorded when it opens and removed when the host closes it; every prompt refreshes
 *    it, and a record idle for seven days is pruned when any agent starts;
 *  - the registry is advisory: a record that cannot be written never stops a session;
 *  - a loop session's first prompt that names an issue (`ABC-123`) is checked against this machine's
 *    claim ledger. A held claim refuses the prompt (`loop-claim-active`) unless its Rex block is
 *    provably gone; a claim with no Rex block, or one Rex could not answer for, refuses too. The
 *    issue is recorded only once the prompt is let through, so a refused session asks again;
 *  - only a loop session is checked, and only for the first issue it names;
 *  - when that issue is let through and `started` is given (a login resolved), the issue is moved to In
 *    Progress once while unstarted. The move only warns on failure and never refuses the prompt.
 */

import * as Effect from "effect/Effect";
import type { AcpRole } from "eris/gates-contract";
import {
  claimActiveText,
  type Exec,
  heldLoopClaim,
  openWorkbenchSession,
  pruneWorkbenchSessions,
  readWorkbenchSessions,
  removeWorkbenchSession,
  rexBlockAlive,
  type Runner,
  touchWorkbenchSession,
} from "../../src/cli/gateway";
import { readEnv } from "../../src/cli/plugin";
import type { ProxyRegistry } from "./proxy";

/** A `rex` answers fast; one that does not is unreachable. */
const REX_TIMEOUT_MS = 10_000;
/** An issue key as people write one. */
const ISSUE_KEY = /\b[A-Z][A-Z0-9]*-\d+\b/;

export interface RegistryInput {
  readonly home: string;
  readonly role: AcpRole;
  readonly runtime: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly runner: Runner;
  readonly now: () => number;
  /** Move the session's issue to In Progress; absent when nobody is signed in. */
  readonly started?: (issue: string) => Promise<void>;
}

export function workbenchRegistry(i: RegistryInput): ProxyRegistry {
  pruneWorkbenchSessions(i.home, i.now());
  const exec: Exec = async (argv) => {
    const r = await i.runner.run([...argv], { timeoutMs: REX_TIMEOUT_MS, env: { ...i.env } });
    if (r.kind !== "ok" && r.kind !== "exit") return null;
    const out = r.stdout.toString("utf8");
    return { code: r.code, stdout: r.code === 0 ? out : `${out}\n${r.stderr.toString("utf8")}` };
  };
  const blocks = async (claim: NonNullable<ReturnType<typeof heldLoopClaim>>): Promise<boolean> => {
    if (claim.rex === undefined) return true;
    const rex = Bun.which("rex", { PATH: readEnv(i.env, "PATH") ?? "" });
    return rex === null || (await Effect.runPromise(rexBlockAlive(exec, rex, claim.rex))) !== "gone";
  };
  return {
    opened: (sessionId, cwd) => openWorkbenchSession(i.home, { sessionId, role: i.role, cwd, runtime: i.runtime, nowMs: i.now() }),
    closed: (sessionId) => removeWorkbenchSession(i.home, sessionId),
    briefHash: (sessionId) => readWorkbenchSessions(i.home, i.now()).find((s) => s.session_id === sessionId)?.brief_sha ?? null,
    issueOf: (sessionId) => readWorkbenchSessions(i.home, i.now()).find((s) => s.session_id === sessionId)?.issue ?? null,
    briefed: (sessionId, briefSha) => {
      touchWorkbenchSession(i.home, sessionId, i.now(), undefined, briefSha);
    },
    prompted: (sessionId, text) =>
      Effect.promise(async () => {
        const known = readWorkbenchSessions(i.home, i.now()).find((s) => s.session_id === sessionId);
        const issue = i.role === "loop" && known?.issue === null ? ISSUE_KEY.exec(text)?.[0] : undefined;
        if (issue !== undefined) {
          const claim = heldLoopClaim(i.home, issue);
          if (claim !== null && (await blocks(claim))) return claimActiveText(claim);
        }
        touchWorkbenchSession(i.home, sessionId, i.now(), issue);
        if (issue !== undefined && i.started !== undefined) await i.started(issue).catch(() => {});
        return null;
      }),
  };
}
