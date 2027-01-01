/**
 * surface-verb.ts — `eris surface lock | unlock | digest`: the command line, read from the plugin's rows,
 * handed to the engines (surface-lock.ts, surface-digest.ts) over the gates client. One thrown
 * `GateFailure` is caught once here and written as its slugged block, as `eris gate` does.
 *
 *   surface lock <name> --reason <why> --authorized <grant>                 stdout: the receipt's comment id, or '-' (already locked)
 *   surface unlock <name> (--authorized <grant> | --mandate <handle>) ...   the same, lifting the lock
 *   surface digest [--since 24h]                                            one row per surface, then one '@digest' line
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ContractFailure } from "eris/gates-contract";
import { CliExit, groupArgs, readArgs, renderFailureBlock, type VerbContext, type VerbHandler } from "../../src/cli/plugin";
import { CHECK_RATE_LIMIT_DELAYS_MS, CHECK_RATE_LIMIT_MAX_WAIT_MS, type GateDeps, linkNote, resolveActorWith, verbFor, writeRun } from "./gate";
import { GateFailure, precondition, usage } from "./failure";
import { resolveMandateSurfaceUnlock } from "./mandate";
import { refuseSecretFlags } from "./record";
import { issuesText, validateSurfacesYaml } from "./registry";
import plugin, { type GateDefaults } from "./index";
import { surfaceDigest } from "./surface-digest";
import { setLock, surfaceLedger } from "./surface-lock";
import { ttlMs } from "./unlock";

const ROWS = plugin.rows;
const DEFAULT_REGISTRY = ".claude/surfaces.yml";

type Sub = "surface lock" | "surface unlock" | "surface digest";
const line = (path: Sub) => `eris ${path} ${ROWS[path].usage}`;

const USAGE = `Usage: eris surface <command>

The per-surface kill switch and the unlock roll-up.

Commands:
  lock   <name> --reason <why> --authorized <grant>
                 Stop <name> from unlocking any one-way action: the next
                 'eris gate ci' unlock leg reads human (a human door-signoff
                 still passes). Immediate, no PR
  unlock <name> (--authorized <grant> | --mandate <handle>) [--reason <why>]
                 Lift the lock; the surface's normal bar applies again
  digest [--since <n>h|<n>d]
                 One row per registry surface, then one '@digest' line for the
                 TPM pulse

A lock is a human write: --authorized 'Dan asked: <request>'; a doctrine: grant
is refused (surface-lock-unauthorized). Lifting a lock accepts a direct-root
passkey mandate (--mandate <handle>, presented from a session:<id> actor) or,
before the org's prose cutover, a human --authorized grant. The lock is a
surface-lock receipt on the surface's ledger issue ('ledger:' in the registry);
a surface with no ledger already stays human-signed. Receipts are written
through the gateway's gate-receipt routes, signed in with 'eris login'.
`;

const LOCK_USAGE = `Usage: ${line("surface lock")}

Stop <name> from unlocking any one-way action: the next 'eris gate ci' unlock leg
reads human (a human door-signoff still passes). Records a surface-lock PASS on the
surface's ledger issue. Immediate, no PR. A registry inside a git checkout must be
committed and pushed first, as for 'eris gate record --artifact'.

  <name>         A surface in the registry that has a ledger
  --reason       Why, in words the next reader can check (required)
  --authorized   A human grant: 'Dan asked: <request>'; a doctrine: grant is refused
  --registry     The surfaces registry (default ${DEFAULT_REGISTRY})
  --actor        Who recorded it (default: as for 'gate record')

stdout: the receipt's comment id, or '-' when the surface is already locked.
`;

const UNLOCK_USAGE = `Usage: ${line("surface unlock")}

Lift a surface lock; the surface's normal bar applies again. Records a surface-lock
AMENDED on the surface's ledger issue (or gate-receipt@v3 when stamped with --mandate).
Immediate, no PR.

  <name>         A surface in the registry that has a ledger
  --mandate      A direct-root passkey mandate handle (mnd_<org>_<secret>) covering
                 surface:unlock for this surface and ledger, presented from a
                 session:<id> actor; the gateway spends one use and stamps
                 gate-receipt@v3 (ERIS_MANDATE is not read)
  --authorized   A human grant: 'Dan asked: <request>'; a doctrine: grant is refused.
                 Beside --mandate, recorded as context; the stamp authorizes
  --reason       Why (default: lifted by operator)
  --registry     The surfaces registry (default ${DEFAULT_REGISTRY})
  --actor        Who recorded it (default: as for 'gate record')

stdout: the receipt's comment id, or '-' when the surface is not locked.
`;

const DIGEST_USAGE = `Usage: ${line("surface digest")}

One row per registry surface, '<surface>\\t<ledger|->\\t<merge>\\t<deploy>\\t<effect>\\t<locked|open|->'
(the unlocked-<action> receipts on its ledger inside the window), then one '@digest'
line for the TPM pulse.

  --since        The window: <n>h or <n>d (default 24h)
  --registry     The surfaces registry (default ${DEFAULT_REGISTRY})
`;

/** Refuse the command line before anything is read: the block, exit 1. */
function refuse(ctx: VerbContext, what: string, path: Sub): never {
  ctx.stderr.write(renderFailureBlock({ slug: "gate-usage", what, fix: `usage: ${line(path)}`, docs: "docs/ERRORS.md#gate-usage" }, ctx.erisDir));
  throw new CliExit(1);
}

async function runSet(to: "locked" | "open", args: string[], ctx: VerbContext, defaults: GateDefaults, deps: GateDeps): Promise<number> {
  const path: Sub = to === "locked" ? "surface lock" : "surface unlock";
  let pos: readonly string[];
  let authorized: string | undefined;
  let reasonFlag: string | undefined;
  let registryFlag: string | undefined;
  let actorFlag: string | undefined;
  let unlockFlags: { readonly "--mandate"?: string | undefined; readonly "--authorized"?: string | undefined } | undefined;
  if (to === "locked") {
    const a = readArgs(ROWS, "surface lock", args, ctx, { help: LOCK_USAGE });
    if (a === null) return 0;
    pos = a.pos;
    ({ "--authorized": authorized, "--reason": reasonFlag, "--registry": registryFlag, "--actor": actorFlag } = a.flags);
  } else {
    const a = readArgs(ROWS, "surface unlock", args, ctx, { help: UNLOCK_USAGE });
    if (a === null) return 0;
    pos = a.pos;
    ({ "--authorized": authorized, "--reason": reasonFlag, "--registry": registryFlag, "--actor": actorFlag } = a.flags);
    unlockFlags = a.flags;
  }
  const [name = ""] = pos;
  const missing = [...(name === "" ? ["<name>"] : []), ...(to === "locked" && reasonFlag === undefined ? ["--reason"] : [])];
  if (missing.length > 0) refuse(ctx, `${path}: missing ${missing.join(", ")}`, path);
  // Before `setLock`, whose refusal of a grant that is not human quotes the grant.
  refuseSecretFlags({ "--authorized": authorized, "--reason": reasonFlag }, defaults.extraSecretRules);
  const v = await verbFor(ctx, defaults, deps);
  const who = await resolveActorWith(defaults, { flag: actorFlag, g: v.g, cwd: v.cwd });
  const registry = registryFlag ?? DEFAULT_REGISTRY;
  const mandate =
    unlockFlags !== undefined
      ? resolveMandateSurfaceUnlock({
          flags: unlockFlags,
          surface: name,
          actor: who.actor,
          resolveLedger: () => surfaceLedger(v.cwd, registry, name).ledger,
        })
      : undefined;
  const link = defaults.receiptLink?.(ctx) ?? null;
  const r = await setLock(await writeRun(v), {
    name,
    to,
    reason: reasonFlag ?? "lifted by operator",
    authorized,
    ...(mandate !== undefined ? { mandate } : {}),
    registry,
    actor: who.actor,
    actorInfo: who.actorInfo,
    receiptLink: link,
  });
  if (r.kind === "noop") {
    ctx.stdout.write("-\n");
    ctx.stderr.write(`INFO ✓ ${name} is already ${to}; nothing recorded\n`);
    return 0;
  }
  ctx.stdout.write(`${r.commentId}\n`);
  const stampNote = r.mandateStamped === true ? `, mandate stamped, record ${r.recordSha256?.slice(0, 12)}` : "";
  ctx.stderr.write(`INFO ✓ ${to === "locked" ? "locked" : "unlocked"} ${name} (ledger ${r.ledger}${stampNote}${linkNote(link, r)})\n`);
  return 0;
}

async function runDigest(args: string[], ctx: VerbContext, defaults: GateDefaults, deps: GateDeps): Promise<number> {
  const a = readArgs(ROWS, "surface digest", args, ctx, { help: DIGEST_USAGE });
  if (a === null) return 0;
  const fl = a.flags;
  const since = fl["--since"] ?? "24h";
  const sinceMs = ttlMs(since);
  if (!Number.isSafeInteger(sinceMs)) refuse(ctx, `surface digest: --since ${since}: not <n>h or <n>d`, "surface digest");
  const v = await verbFor(ctx, defaults, deps);
  if (Number.isNaN(new Date(v.now.getTime() - sinceMs).getTime())) refuse(ctx, `surface digest: --since ${since}: exceeds supported date range`, "surface digest");
  const registry = fl["--registry"] ?? DEFAULT_REGISTRY;
  const file = resolve(v.cwd, registry);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return usage(`--registry ${registry}: cannot read ${file}`, "Run from a checkout whose registry exists, or pass --registry <file>.");
  }
  const parsed = validateSurfacesYaml(text);
  if (!parsed.ok) return precondition("gate-surfaces-invalid", `${registry}: ${issuesText(parsed.issues)}`, "Fix each violation the line names; the registry is strict about unknown keys.");
  const retry = v.retry(CHECK_RATE_LIMIT_DELAYS_MS, CHECK_RATE_LIMIT_MAX_WAIT_MS, (waitMs, attempt) =>
    ctx.stderr.write(`WARN the store rate-limited the receipt read; retry ${attempt}/${CHECK_RATE_LIMIT_DELAYS_MS.length} in ${Math.round(waitMs / 1000)}s\n`),
  );
  const d = await surfaceDigest(await v.endpoint(), retry, parsed.value, sinceMs, v.now);
  for (const r of d.rows) ctx.stdout.write(`${r.name}\t${r.ledger ?? "-"}\t${r.counts.merge}\t${r.counts.deploy}\t${r.counts.effect}\t${r.lock}\n`);
  ctx.stdout.write(`@digest\t${d.line}\n`);
  return 0;
}

/** The `eris surface` group: dispatch, then one place that renders a failure. */
export function surfaceHandler(defaults: GateDefaults = {}, deps: GateDeps = {}): VerbHandler {
  return async (args, ctx) => {
    const g = groupArgs(ROWS, "surface", args);
    if (g.kind === "bare" || g.kind === "help") {
      ctx.stdout.write(USAGE);
      return 0;
    }
    if (g.kind === "unknown") {
      ctx.stderr.write(`ERROR Unknown surface command: ${g.sub}\n`);
      return 1;
    }
    try {
      if (g.sub === "digest") return await runDigest(g.rest, ctx, defaults, deps);
      return await runSet(g.sub === "lock" ? "locked" : "open", g.rest, ctx, defaults, deps);
    } catch (e) {
      if (!(e instanceof GateFailure)) throw e;
      const f: ContractFailure = e.failure;
      ctx.stderr.write(renderFailureBlock({ slug: f.slug, what: f.what, fix: f.fix, docs: f.docs }, ctx.erisDir));
      return f.exit;
    }
  };
}
