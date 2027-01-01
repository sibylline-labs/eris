/**
 * admin.ts — the org administration and signer verbs of `eris mandate`:
 *
 *   eris mandate status [--output json]
 *   eris mandate signers list [--output json]
 *   eris mandate signers revoke <grant_id> [--output json]
 *   eris mandate break-glass veto <break_glass_id> [--output json]
 *   eris mandate requests list [--output json]
 *   eris mandate requests reject <request_id> [--output json]
 *   eris mandate passkeys remove <credential_id> [--output json]
 *
 * Invariants:
 *  - None of these verbs reads or presents `ERIS_MANDATE`: every call authenticates with the
 *    `eris login` bearer alone.
 *  - Every positional id is validated before any login credential is read or network call sent
 *    (exit 2 `mandate-usage`).
 *  - Writes make one attempt and are never retried; the adapter refuses any 200 carrying a
 *    bearer-shaped string (`mandate-contract-mismatch`).
 *
 * Exit status: 0 done; 2 `mandate-usage` (nothing sent); 3 precondition or service refusal,
 * with empty stdout in text mode.
 */

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { decodeResult, ErisError, fn, HeraCli } from "@sibylline-labs/hera/cli";
import { heraCtx, ok, renderFailureBlock, type VerbContext } from "../../src/cli/gateway";
import { MandateAdapter, toErisError } from "./adapter";
import { liveLayer, type MandateDeps, readMandateArgs, scrubDiagnostic } from "./common";
import { groupArgs, usageLine, type VerbPath } from "./verbs";
import {
  MandateCredentialId,
  MandateId,
  MandateResourceId,
  type MandateRequestsList,
  type MandateSignersList,
  type MandateStatus,
} from "./wire";

const STATUS_HELP = `Usage: ${usageLine("mandate status")}

Show the org's mandate governance state, any break-glass request, and your own
signer roles and enrolled passkeys. Reading spends nothing, and ERIS_MANDATE is ignored.

  --output json          {has_owner, two_owner_ratchet, active_owner_count, frozen, break_glass, me}

Text prints one '<field><TAB><value>' line per fact, a 'key' line per enrolled passkey
and 'break_glass' lines when a break-glass record exists.

Exit status: 0 printed; 2 invalid arguments (mandate-usage); 3 not signed in, refused,
unreachable or contract mismatch.
See docs/MANDATE.md.
`;

const SIGNERS_USAGE = `Usage: eris mandate signers <command>

List and revoke org mandate signer grants.

Commands:
  list [--output json]                  List the org's signer grants (owner, admin, auditor)
  revoke <grant_id> [--output json]     Revoke a signer grant and end mandates signed under it

See docs/MANDATE.md.
`;

const SIGNERS_LIST_HELP = `Usage: ${usageLine("mandate signers list")}

List the org's signer grants (owner, admin, auditor). Reading spends nothing.

  --output json          {grants: [{id, kind, grantor_member_id, grantee_member_id, ceiling, exp, status, active, created_at, revoked_at, revoked_by}]}

Text prints one line per grant, TAB-separated, nothing for an empty list:
  <id> <kind> <status> <active: yes|no> <grantee_member_id> <grantor_member_id> <expires: ISO time> <ceiling>

Exit status: 0 printed; 2 invalid arguments (mandate-usage); 3 not signed in, refused,
unreachable or contract mismatch.
See docs/MANDATE.md.
`;

const SIGNERS_REVOKE_HELP = `Usage: ${usageLine("mandate signers revoke")}

Revoke a signer grant and end mandates signed under it. One attempt; never retried.

  <grant_id>             The signer grant id to revoke (from 'eris mandate signers list')
  --output json          {id, status: "revoked", ended}

Exit status: 0 revoked; 2 invalid arguments (mandate-usage); 3 not signed in, refused
(mandate-signer-grant-not-found, mandate-last-owner-passkey, mandate-store-forbidden),
unreachable or contract mismatch.
See docs/MANDATE.md.
`;

const BREAK_GLASS_USAGE = `Usage: eris mandate break-glass <command>

Manage an org mandate break-glass request.

Commands:
  veto <break_glass_id> [--output json]   Veto a pending break-glass request

See docs/MANDATE.md.
`;

const BREAK_GLASS_VETO_HELP = `Usage: ${usageLine("mandate break-glass veto")}

Veto a pending break-glass request for the org. One attempt; never retried.

  <break_glass_id>       The break-glass id to veto (from 'eris mandate status')
  --output json          {id, status: "vetoed", vetoed_at}

Exit status: 0 vetoed; 2 invalid arguments (mandate-usage); 3 not signed in, refused
(mandate-break-glass-not-found, mandate-break-glass-not-pending, mandate-member-inactive,
mandate-store-forbidden), unreachable or contract mismatch.
See docs/MANDATE.md.
`;

const REQUESTS_USAGE = `Usage: eris mandate requests <command>

List and reject mandate root requests.

Commands:
  list [--output json]                  List mandate root requests visible to signers
  reject <request_id> [--output json]   Reject a pending mandate root request

See docs/MANDATE.md.
`;

const REQUESTS_LIST_HELP = `Usage: ${usageLine("mandate requests list")}

List mandate root requests visible to signers. Reading spends nothing.

  --output json          {requests: [{request_id, status, terms, iat, expires_at, mandate_id, context?}]}

Text prints one line per request, TAB-separated, nothing for an empty list:
  <request_id> <status> <expires: ISO time> <max_uses> <max_depth> <mandate_id|-> <scope>...

Exit status: 0 printed; 2 invalid arguments (mandate-usage); 3 not signed in, refused,
unreachable or contract mismatch.
See docs/MANDATE.md.
`;

const REQUESTS_REJECT_HELP = `Usage: ${usageLine("mandate requests reject")}

Reject a pending mandate root request. One attempt; never retried.

  <request_id>           The root request ULID to reject (from 'eris mandate requests list')
  --output json          {_tag: "rejected", request_id}

Exit status: 0 rejected; 2 invalid arguments (mandate-usage); 3 not signed in, refused
(mandate-unknown-request, mandate-request-expired, mandate-already-signed,
mandate-already-claimed, mandate-request-rejected, mandate-member-inactive,
mandate-store-forbidden), unreachable or contract mismatch.
See docs/MANDATE.md.
`;

const PASSKEYS_USAGE = `Usage: eris mandate passkeys <command>

Manage your enrolled mandate passkeys.

Commands:
  remove <credential_id> [--output json]   Remove one of your enrolled passkeys

See docs/MANDATE.md.
`;

const PASSKEYS_REMOVE_HELP = `Usage: ${usageLine("mandate passkeys remove")}

Remove one of your enrolled passkeys by credential id. One attempt; never retried.

  <credential_id>        The credential id to remove (1-1024 chars, from 'eris mandate status')
  --output json          {removed: true}

Exit status: 0 removed; 2 invalid arguments (mandate-usage); 3 not signed in, refused
(mandate-passkey-not-found, mandate-last-owner-passkey, mandate-member-inactive),
unreachable or contract mismatch.
See docs/MANDATE.md.
`;

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();
const yn = (value: boolean): string => (value ? "yes" : "no");
const row = (field: string, ...values: ReadonlyArray<string | number>): string => [field, ...values].join("\t");

function unknownSub(group: string, sub: string, ctx: VerbContext): number {
  ctx.stderr.write(
    renderFailureBlock(
      {
        slug: "mandate-usage",
        what: `Unknown ${group} command: ${scrubDiagnostic(sub)}`,
        fix: `Run 'eris ${group} --help' to list the ${group} commands.`,
        docs: "docs/ERRORS.md#mandate-usage",
      },
      ctx.erisDir,
    ),
  );
  return 2;
}

function usageRefusal(path: VerbPath, what: string): ErisError {
  return ErisError.usage("mandate-usage", {
    what: `${path}: ${scrubDiagnostic(what)}`,
    fix: `Run 'eris ${path} --help' (${usageLine(path)}).`,
    docs: "docs/ERRORS.md#mandate-usage",
  });
}

function refuseEarly(path: VerbPath, err: ErisError, ctx: VerbContext, deps: MandateDeps): Promise<number> {
  return HeraCli.verb({
    name: `eris ${path}`,
    slug: "mandate-usage",
    handler: () =>
      fn("MandateCli.refuse")(function* () {
        return yield* err;
      })(),
  }).run(undefined, heraCtx(ctx, deps.cwd));
}

/** Text rendering for `eris mandate status`. */
export function statusLines(s: MandateStatus): string[] {
  const lines = [
    row("has_owner", yn(s.has_owner)),
    row("two_owner_ratchet", yn(s.two_owner_ratchet)),
    row("active_owner_count", s.active_owner_count),
    row("frozen", yn(s.frozen)),
    row("member_id", s.me.member_id),
    row("owner", yn(s.me.owner)),
    row("pending_owner", yn(s.me.pending_owner)),
    row("admin_signer", yn(s.me.admin_signer)),
    row("auditor", yn(s.me.auditor)),
    row("break_glass_target", yn(s.me.break_glass_target)),
    row("can_enrol", yn(s.me.can_enrol)),
    row("can_sign", yn(s.me.can_sign)),
    row("can_veto_break_glass", yn(s.me.can_veto_break_glass)),
    row("passkeys", s.me.passkeys),
    ...s.me.keys.map((k) => row("key", k.credential_id, k.created_at)),
  ];
  if (s.break_glass === null) {
    lines.push(row("break_glass", "none"));
  } else {
    const bg = s.break_glass;
    lines.push(row("break_glass", bg.id, bg.status, bg.initiated_at, bg.completes_at));
    if (bg.notified_at !== null) lines.push(row("break_glass_notified_at", bg.notified_at));
    if (bg.vetoed_at !== null) lines.push(row("break_glass_vetoed", bg.vetoed_at, bg.vetoed_by ?? "-"));
    if (bg.completed_at !== null) lines.push(row("break_glass_completed_at", bg.completed_at));
    lines.push(row("break_glass_targets", bg.target_member_ids.length === 0 ? "-" : bg.target_member_ids.join(",")));
  }
  return lines;
}

/** Text rendering for `eris mandate signers list`. */
export function signersLines(list: MandateSignersList): string[] {
  return list.grants.map((g) =>
    [
      g.id,
      g.kind,
      g.status,
      yn(g.active),
      g.grantee_member_id,
      g.grantor_member_id,
      iso(g.exp),
      g.ceiling === null ? "*" : g.ceiling.length === 0 ? "-" : g.ceiling.join(","),
    ].join("\t"),
  );
}

/** Text rendering for `eris mandate requests list`. */
export function requestsLines(list: MandateRequestsList): string[] {
  return list.requests.map((r) =>
    [r.request_id, r.status, iso(r.expires_at), r.terms.max_uses, r.terms.max_depth, r.mandate_id ?? "-", ...r.terms.scopes].join("\t"),
  );
}

// --- status --------------------------------------------------------------------------------------

export async function runMandateStatus(args: string[], ctx: VerbContext, deps: MandateDeps = {}): Promise<number> {
  const parsed = readMandateArgs("mandate status", args, ctx, STATUS_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const verb = HeraCli.verb({
    name: "eris mandate status",
    slug: "mandate-usage",
    layer: liveLayer(ctx, deps),
    handler: (_a, hctx) =>
      fn("MandateCli.status")(function* () {
        const api = yield* MandateAdapter.current;
        const status = yield* Effect.mapError(api.getStatus(), toErisError);
        hctx.stdout(hctx.isJson ? `${JSON.stringify(status)}\n` : `${statusLines(status).join("\n")}\n`);
      })(),
  });
  return verb.run(undefined, heraCtx(ctx, deps.cwd));
}

// --- signers -------------------------------------------------------------------------------------

async function runSignersList(args: string[], ctx: VerbContext, deps: MandateDeps): Promise<number> {
  const parsed = readMandateArgs("mandate signers list", args, ctx, SIGNERS_LIST_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const verb = HeraCli.verb({
    name: "eris mandate signers list",
    slug: "mandate-usage",
    layer: liveLayer(ctx, deps),
    handler: (_a, hctx) =>
      fn("MandateCli.signersList")(function* () {
        const api = yield* MandateAdapter.current;
        const list = yield* Effect.mapError(api.listSigners(), toErisError);
        const lines = signersLines(list);
        hctx.stdout(hctx.isJson ? `${JSON.stringify(list)}\n` : lines.length === 0 ? "" : `${lines.join("\n")}\n`);
      })(),
  });
  return verb.run(undefined, heraCtx(ctx, deps.cwd));
}

const ResourceIdArgs = Schema.Struct({ id: MandateResourceId });

async function runSignersRevoke(args: string[], ctx: VerbContext, deps: MandateDeps): Promise<number> {
  const parsed = readMandateArgs("mandate signers revoke", args, ctx, SIGNERS_REVOKE_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const [id = ""] = parsed.success.pos;
  if (decodeResult(MandateResourceId, id)._tag !== "Success") {
    return refuseEarly("mandate signers revoke", usageRefusal("mandate signers revoke", "<grant_id> must be a valid non-bearer signer grant id"), ctx, deps);
  }
  const verb = HeraCli.verb({
    name: "eris mandate signers revoke",
    slug: "mandate-usage",
    args: ResourceIdArgs,
    layer: liveLayer(ctx, deps),
    handler: (a, hctx) =>
      fn("MandateCli.signersRevoke")(function* () {
        const api = yield* MandateAdapter.current;
        const res = yield* Effect.mapError(api.revokeSigner(a.id), toErisError);
        if (hctx.isJson) {
          hctx.stdout(`${JSON.stringify(res)}\n`);
        } else {
          hctx.stdout(`${res.id}\t${res.status}\t${res.ended}\n`);
          ok(`signer grant ${res.id} revoked (${res.ended} mandate${res.ended === 1 ? "" : "s"} ended)`, ctx.stderr);
        }
      })(),
  });
  return verb.run({ id }, heraCtx(ctx, deps.cwd));
}

export async function runMandateSigners(args: string[], ctx: VerbContext, deps: MandateDeps = {}): Promise<number> {
  const g = groupArgs("mandate signers", args);
  switch (g.kind) {
    case "bare":
    case "help":
      ctx.stdout.write(SIGNERS_USAGE);
      return 0;
    case "sub":
      return g.sub === "list" ? runSignersList(g.rest, ctx, deps) : runSignersRevoke(g.rest, ctx, deps);
    case "unknown":
      return unknownSub("mandate signers", g.sub, ctx);
  }
}

// --- break-glass ---------------------------------------------------------------------------------

async function runBreakGlassVeto(args: string[], ctx: VerbContext, deps: MandateDeps): Promise<number> {
  const parsed = readMandateArgs("mandate break-glass veto", args, ctx, BREAK_GLASS_VETO_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const [id = ""] = parsed.success.pos;
  if (decodeResult(MandateResourceId, id)._tag !== "Success") {
    return refuseEarly(
      "mandate break-glass veto",
      usageRefusal("mandate break-glass veto", "<break_glass_id> must be a valid non-bearer break-glass id"),
      ctx,
      deps,
    );
  }
  const verb = HeraCli.verb({
    name: "eris mandate break-glass veto",
    slug: "mandate-usage",
    args: ResourceIdArgs,
    layer: liveLayer(ctx, deps),
    handler: (a, hctx) =>
      fn("MandateCli.breakGlassVeto")(function* () {
        const api = yield* MandateAdapter.current;
        const res = yield* Effect.mapError(api.vetoBreakGlass(a.id), toErisError);
        if (hctx.isJson) {
          hctx.stdout(`${JSON.stringify(res)}\n`);
        } else {
          hctx.stdout(`${res.id}\t${res.status}\t${res.vetoed_at}\n`);
          ok(`break-glass ${res.id} vetoed at ${res.vetoed_at}`, ctx.stderr);
        }
      })(),
  });
  return verb.run({ id }, heraCtx(ctx, deps.cwd));
}

export async function runMandateBreakGlass(args: string[], ctx: VerbContext, deps: MandateDeps = {}): Promise<number> {
  const g = groupArgs("mandate break-glass", args);
  switch (g.kind) {
    case "bare":
    case "help":
      ctx.stdout.write(BREAK_GLASS_USAGE);
      return 0;
    case "sub":
      return runBreakGlassVeto(g.rest, ctx, deps);
    case "unknown":
      return unknownSub("mandate break-glass", g.sub, ctx);
  }
}

// --- requests ------------------------------------------------------------------------------------

async function runRequestsList(args: string[], ctx: VerbContext, deps: MandateDeps): Promise<number> {
  const parsed = readMandateArgs("mandate requests list", args, ctx, REQUESTS_LIST_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const verb = HeraCli.verb({
    name: "eris mandate requests list",
    slug: "mandate-usage",
    layer: liveLayer(ctx, deps),
    handler: (_a, hctx) =>
      fn("MandateCli.requestsList")(function* () {
        const api = yield* MandateAdapter.current;
        const list = yield* Effect.mapError(api.listRequests(), toErisError);
        const lines = requestsLines(list);
        hctx.stdout(hctx.isJson ? `${JSON.stringify(list)}\n` : lines.length === 0 ? "" : `${lines.join("\n")}\n`);
      })(),
  });
  return verb.run(undefined, heraCtx(ctx, deps.cwd));
}

const RequestIdArgs = Schema.Struct({ id: MandateId });

async function runRequestsReject(args: string[], ctx: VerbContext, deps: MandateDeps): Promise<number> {
  const parsed = readMandateArgs("mandate requests reject", args, ctx, REQUESTS_REJECT_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const [id = ""] = parsed.success.pos;
  if (decodeResult(MandateId, id)._tag !== "Success") {
    return refuseEarly(
      "mandate requests reject",
      usageRefusal("mandate requests reject", "<request_id> must be a 26-character ULID"),
      ctx,
      deps,
    );
  }
  const verb = HeraCli.verb({
    name: "eris mandate requests reject",
    slug: "mandate-usage",
    args: RequestIdArgs,
    layer: liveLayer(ctx, deps),
    handler: (a, hctx) =>
      fn("MandateCli.requestsReject")(function* () {
        const api = yield* MandateAdapter.current;
        const res = yield* Effect.mapError(api.rejectRequest(a.id), toErisError);
        if (hctx.isJson) {
          hctx.stdout(`${JSON.stringify(res)}\n`);
        } else {
          hctx.stdout(`${res.request_id}\trejected\n`);
          ok(`mandate request ${res.request_id} rejected`, ctx.stderr);
        }
      })(),
  });
  return verb.run({ id }, heraCtx(ctx, deps.cwd));
}

export async function runMandateRequests(args: string[], ctx: VerbContext, deps: MandateDeps = {}): Promise<number> {
  const g = groupArgs("mandate requests", args);
  switch (g.kind) {
    case "bare":
    case "help":
      ctx.stdout.write(REQUESTS_USAGE);
      return 0;
    case "sub":
      return g.sub === "list" ? runRequestsList(g.rest, ctx, deps) : runRequestsReject(g.rest, ctx, deps);
    case "unknown":
      return unknownSub("mandate requests", g.sub, ctx);
  }
}

// --- passkeys ------------------------------------------------------------------------------------

const CredentialIdArgs = Schema.Struct({ credentialId: MandateCredentialId });

async function runPasskeysRemove(args: string[], ctx: VerbContext, deps: MandateDeps): Promise<number> {
  const parsed = readMandateArgs("mandate passkeys remove", args, ctx, PASSKEYS_REMOVE_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const [credentialId = ""] = parsed.success.pos;
  if (decodeResult(MandateCredentialId, credentialId)._tag !== "Success") {
    return refuseEarly(
      "mandate passkeys remove",
      usageRefusal("mandate passkeys remove", "<credential_id> must be 1-1024 non-control characters holding no bearer"),
      ctx,
      deps,
    );
  }
  const verb = HeraCli.verb({
    name: "eris mandate passkeys remove",
    slug: "mandate-usage",
    args: CredentialIdArgs,
    layer: liveLayer(ctx, deps),
    handler: (a, hctx) =>
      fn("MandateCli.passkeysRemove")(function* () {
        const api = yield* MandateAdapter.current;
        const res = yield* Effect.mapError(api.removePasskey(a.credentialId), toErisError);
        if (hctx.isJson) {
          hctx.stdout(`${JSON.stringify(res)}\n`);
        } else {
          hctx.stdout(`${a.credentialId}\tremoved\n`);
          ok(`passkey ${a.credentialId} removed`, ctx.stderr);
        }
      })(),
  });
  return verb.run({ credentialId }, heraCtx(ctx, deps.cwd));
}

export async function runMandatePasskeys(args: string[], ctx: VerbContext, deps: MandateDeps = {}): Promise<number> {
  const g = groupArgs("mandate passkeys", args);
  switch (g.kind) {
    case "bare":
    case "help":
      ctx.stdout.write(PASSKEYS_USAGE);
      return 0;
    case "sub":
      return runPasskeysRemove(g.rest, ctx, deps);
    case "unknown":
      return unknownSub("mandate passkeys", g.sub, ctx);
  }
}
