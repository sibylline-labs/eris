/**
 * push.ts — `eris doctrine push`: save the org's locally edited policy tree as its hosted policy over the
 * gates client (docs/dev/GATES-CLIENT.md), then swap in the saved bundle as a verified tree.
 *
 * Invariants:
 *  - The live policy is read first, and a push is refused (`doctrine-push-stale`) unless its `bundle_sha` is
 *    the tree manifest's: the edits were made on that base, so saving them over a newer save would revert it.
 *  - A tree whose files decode to the base bundle saves nothing: the live policy is re-materialized.
 *  - An edited tree holding a secret the outbound scan matches is refused before the save and before any
 *    approval request: the gateway keeps every saved version.
 *  - The save is sent once. On any refusal the tree is left exactly as the operator left it.
 *  - `ERIS_GATES_APPROVAL`, when set, is shape-checked before any request and rides only as the PUT body's
 *    `mandate_handle`: it is a bearer capability, so no output, failure or log line carries it.
 */

import { lstatSync, realpathSync } from "node:fs";
import { bundleChanges, type ContractFailure, fail, fetchOrgPolicy, GATES_APPROVE_URL, gatesEndpoint, type MandateHandle, type Outcome, parseMandateHandle, putOrgPolicy, succeed } from "eris/gates-contract";
import { CliExit, readArgs, renderFailureBlock, type VerbContext } from "../../src/cli/plugin";
import { type ApprovalFailure, obtainGatesApproval } from "./approval";
import plugin from "./index";
import { materialize, orgPath, readLocalBundle } from "./org-tree";
import { type PullDeps, resolveOrg } from "./pull";
import { secretFailure } from "./set";

const ROWS = plugin.rows;

export type DoctrinePushOutcome<A> = { readonly ok: true; readonly value: A } | { readonly ok: false; readonly failure: ContractFailure | ApprovalFailure };

export const PUSH_USAGE = `Usage: eris doctrine push [--no-wait] [--no-open] [--output json]

Save the org's policy as you edited it under ~/.eris/doctrine/<orgId>/
(doctrine.md, profiles.yaml, overrides.yaml, mandated.yaml, loops/<slug>.md; manifest.json
is read for the base only) with PUT /v1/gates/policy on the 'eris login' bearer of an org
admin, then replace the tree with the saved bundle, verified (so 'eris doctrine
check' passes). The saved files are re-rendered from the bundle, so YAML
comments and layout are normalized. An unedited tree saves nothing.

When the org has a Mandate, a save that loosens its policy needs a passkey
approval. Unless ERIS_GATES_APPROVAL is set or --no-wait is passed, eris opens
a one-use approval request, prints the sign URL to stderr (opening a browser on
a TTY unless --no-open), waits for the passkey signature, and resends the save
once with the claimed handle held in memory only. You can also get a handle at
${GATES_APPROVE_URL} and rerun with ERIS_GATES_APPROVAL=<handle> eris doctrine
push (it covers one save, is spent only on a save that needs it, and is never
printed).

Flags:
  --no-wait   Do not open or wait for a passkey approval request on a widening refusal
  --no-open   Print the passkey approval link without opening a browser

Refused, with the tree left as it is, when the live policy moved since your
pull (doctrine-push-stale), when the tree holds a file a bundle does not carry
or does not decode (doctrine-push-invalid), when an edited file holds a
secret (gate-secret-detected, exit 2), when the save needs an approval or
the one sent was refused (doctrine-push-needs-approval), when an approval wait
times out (mandate-request-timeout, exit 124), or when the bearer is
not an org admin's (doctrine-push-refused). Prints
'<orgId>\\t<bundle_sha>\\t<version|unchanged>', then on stderr 'INFO changed: ...'
and, for a widening, 'INFO widened (<auth_mode>): ...'; JSON:
{ org, bundle_sha, version, saved_at, dir, pushed, widened, reasons, auth_mode, changed }.
`;

/** What a push did: the org, the bundle now live, the version it made (null when nothing was saved), the tree swapped in, and how the save was judged. */
export interface Pushed {
  readonly org: string;
  readonly bundle_sha: string;
  readonly version: number | null;
  readonly saved_at: string | null;
  readonly dir: string;
  readonly pushed: boolean;
  /** Whether the save loosened the policy; null when nothing was saved or the gateway did not say. */
  readonly widened: boolean | null;
  readonly reasons: readonly string[];
  /** What authorised the save; null when nothing was saved or the gateway did not say. */
  readonly auth_mode: string | null;
  /** The parts of the base the save changed; empty when nothing was saved. */
  readonly changed: readonly string[];
}

const badApproval = (target: "policy" | "settings"): ContractFailure => ({
  slug: "doctrine-push-needs-approval",
  what: "ERIS_GATES_APPROVAL is set but is not an approval handle (mnd_...), so nothing was sent",
  fix:
    target === "policy"
      ? `Copy the handle again from ${GATES_APPROVE_URL} (or unset ERIS_GATES_APPROVAL), then rerun 'eris doctrine push'. To discard the local edits and restore the shared tree, run 'eris doctrine pull --force'.`
      : `Copy the handle again from ${GATES_APPROVE_URL} (or unset ERIS_GATES_APPROVAL), then rerun 'eris doctrine settings set'.`,
  docs: "docs/ERRORS.md#doctrine-push-needs-approval",
  exit: 3,
});

/** `ERIS_GATES_APPROVAL` as a handle; undefined when unset or blank; the refusal when it is not handle-shaped. */
export function approvalFrom(env: Readonly<Record<string, string | undefined>>, target: "policy" | "settings" = "policy"): Outcome<MandateHandle | undefined> {
  const raw = env.ERIS_GATES_APPROVAL?.trim() ?? "";
  if (raw === "") return succeed(undefined);
  const handle = parseMandateHandle(raw);
  return handle === null ? fail(badApproval(target)) : succeed(handle);
}

const notPulled = (org: string): ContractFailure => ({
  slug: "doctrine-file-missing",
  what: `~/.eris/doctrine/${org}/ holds no pulled policy, so there is no base to push edits from`,
  fix: "Run 'eris doctrine pull', edit the files under ~/.eris/doctrine/<orgId>/, then 'eris doctrine push'.",
  docs: "docs/ERRORS.md#doctrine-file-missing",
  exit: 3,
});

const APPROVAL_DISCARDED_NOTE =
  " The one-use passkey approval was claimed and discarded unspent (nothing was pushed); you will be asked to approve again on the next widening push.";

const withDiscardedApproval = (f: ContractFailure): ContractFailure => ({
  ...f,
  fix: `${f.fix}${APPROVAL_DISCARDED_NOTE}`,
});

const stale = (org: string, base: string, live: string): ContractFailure => ({
  slug: "doctrine-push-stale",
  what: `~/.eris/doctrine/${org}/ was edited on policy ${base}, but the org's live policy is now ${live}; pushing would revert that save`,
  fix: "Copy your edited files out of ~/.eris/doctrine/<orgId>/, run 'eris doctrine pull --force', re-apply them, then 'eris doctrine push'.",
  docs: "docs/ERRORS.md#doctrine-push-stale",
  exit: 3,
});

/** Push the tree of the org this directory acts as: the live bundle it now holds, or the failure. */
export async function pushOrg(ctx: VerbContext, deps: PullDeps = {}): Promise<DoctrinePushOutcome<Pushed>> {
  const resolved = await resolveOrg(ctx, deps, "there is no org policy to push");
  if (!resolved.ok) return resolved;
  const { org, home, bearer } = resolved.value;
  const approval = approvalFrom(ctx.env);
  if (!approval.ok) return approval;
  let dir: string;
  try {
    lstatSync(orgPath(home, org));
    dir = realpathSync(orgPath(home, org));
  } catch {
    return fail(notPulled(org));
  }
  const local = await readLocalBundle(dir, org);
  if (!local.ok) return local;
  const ep = gatesEndpoint(bearer.url, bearer.token, { fetch: deps.fetch });
  if (!ep.ok) return ep;
  const live = await fetchOrgPolicy(ep.value);
  if (!live.ok) return live;
  if (live.value.bundle_sha !== local.value.manifest.bundle_sha) return fail(stale(org, local.value.manifest.bundle_sha, live.value.bundle_sha));
  const now = (deps.now ?? (() => new Date()))();
  if (local.value.bundle_sha === live.value.bundle_sha) {
    const kept = await materialize(home, org, live.value, now);
    if (!kept.ok) return kept;
    return succeed({ org, bundle_sha: live.value.bundle_sha, version: null, saved_at: null, dir: kept.value, pushed: false, widened: null, reasons: [], auth_mode: null, changed: [] });
  }
  const leaked = secretFailure({ ...local.value.bundle });
  if (leaked !== null) return fail(leaked);
  let saved = await putOrgPolicy(ep.value, local.value.bundle, { base: live.value.bundle, mandateHandle: approval.value });
  if (!saved.ok && saved.failure.slug === "doctrine-push-needs-approval" && approval.value === undefined && deps.noWait !== true) {
    const changed = bundleChanges(live.value.bundle, local.value.bundle);
    const summary = changed.length > 0 ? `Push Gates policy: ${changed.join(", ")}` : "Push Gates policy";
    const handoff = await obtainGatesApproval({
      ctx,
      bearer,
      deps,
      summary,
      fallbackSummary: "Push Gates policy",
      ttlSeconds: live.value.settings.approval_ttl_seconds,
    });
    if (handoff.kind === "failed") return { ok: false, failure: handoff.failure };
    if (handoff.kind === "approved") {
      const latest = await fetchOrgPolicy(ep.value);
      if (!latest.ok) return fail(withDiscardedApproval(latest.failure));
      if (latest.value.bundle_sha !== live.value.bundle_sha) {
        return fail(withDiscardedApproval(stale(org, live.value.bundle_sha, latest.value.bundle_sha)));
      }
      saved = await putOrgPolicy(ep.value, local.value.bundle, { base: live.value.bundle, mandateHandle: handoff.mandateHandle });
    }
  }
  if (!saved.ok) return saved;
  const reread = await fetchOrgPolicy(ep.value);
  if (!reread.ok) return reread;
  const swapped = await materialize(home, org, reread.value, (deps.now ?? (() => new Date()))());
  if (!swapped.ok) return swapped;
  const { version, saved_at, widened, reasons, auth_mode, changed } = saved.value;
  return succeed({ org, bundle_sha: reread.value.bundle_sha, version, saved_at, dir: swapped.value, pushed: true, widened, reasons, auth_mode, changed });
}

/** `eris doctrine push`. */
export async function runPush(args: string[], ctx: VerbContext, deps: PullDeps = {}): Promise<number> {
  const a = readArgs(ROWS, "doctrine push", args, ctx, { help: PUSH_USAGE });
  if (a === null) return 0;
  const pushed = await pushOrg(ctx, {
    ...deps,
    ...(a.flags["--no-wait"] === true ? { noWait: true } : {}),
    ...(a.flags["--no-open"] === true ? { noOpen: true } : {}),
  });
  if (!pushed.ok) {
    ctx.stderr.write(renderFailureBlock({ slug: pushed.failure.slug, what: pushed.failure.what, fix: pushed.failure.fix, docs: pushed.failure.docs }, ctx.erisDir));
    throw new CliExit(pushed.failure.exit);
  }
  const p = pushed.value;
  if (ctx.format === "json") {
    ctx.stdout.write(`${JSON.stringify(p)}\n`);
    return 0;
  }
  ctx.stdout.write(`org ${p.org}\tbundle_sha ${p.bundle_sha}\tversion ${p.version ?? "unchanged"}\n`);
  if (p.pushed) {
    ctx.stderr.write(`INFO changed: ${p.changed.length > 0 ? p.changed.join(", ") : "nothing the bundle names"}\n`);
    if (p.widened === true) ctx.stderr.write(`INFO widened (${p.auth_mode ?? "unknown"}): ${p.reasons.length > 0 ? p.reasons.join("; ") : "no reason given"}\n`);
  }
  return 0;
}
