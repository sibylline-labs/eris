/**
 * resolve.ts — `eris socrates resolve <epic>`, loaded only when `eris socrates
 * resolve` dispatches (./submit.ts routes the group).
 *
 * Asks the endpoint to resolve one closed review Epic and prints its receipt:
 * what was applied, what was carried over and to which Epic. With no Epic it
 * asks the endpoint to resolve every closed Epic it has no receipt for, and
 * prints one receipt per Epic. The server does
 * every Linear read and write; this verb names the Epic and, with --amend, the
 * edits to make to Done children before they are written.
 *
 * Invariants:
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over the
 *     body: a gitleaks hit refuses it (`socrates-secret-detected`).
 *   - The request body is `SocratesResolveRequest`'s parse; the reply is read
 *     only through `SocratesResolveResponse` (./client.ts owns the exchange).
 *   - The client holds no Linear access, so it never finds closed Epics
 *     itself: a named Epic is the contract's request, and a bare run sends the
 *     sweep request, which names none and lets the server find them. The Epic's
 *     path comment still names the exact command.
 *   - A bare run stops calling when the server says nothing remains, or when a
 *     call resolved nothing (the Epics left are ones it skipped), so a run
 *     always ends; `--amend` needs an Epic, since an amendment names a child of one.
 *   - Only an Epic the server reports `failed` fails the run; one it left
 *     alone as open, too large, being settled or gone is printed and exits 0.
 *   - A repeat run prints the server's stored receipt. The client keeps no
 *     state and cannot tell a first run from a repeat.
 *   - An amendment is never assumed applied: a resolved receipt that does not
 *     name every amended child fails (`socrates-amend-ignored`), since a server
 *     without amendments resolves the Epic with the filed text instead.
 */

import { scanStrings } from "eris/outbound-scan";
import { readArgs, shownWord, type VerbContext } from "../../src/cli/plugin";
import { checkEntryStatement, checkEntryTitle } from "./answers";
import { fail, postSocrates, printable, type SocratesDeps, socratesEndpoint } from "./client";
import { decode } from "./decode";
import plugin from "./index";
import { closedStruct, SOCRATES_CONTRACT_VERSION } from "./socrates-contract.v1";
import {
  SOCRATES_AMEND_TARGETS,
  SOCRATES_ROUTES,
  SocratesAmendmentFields,
  SocratesResolvePendingRequest,
  SocratesResolvePendingResponse,
  SocratesResolveRequest,
  SocratesResolveResponse,
  type SocratesResolveAmendment,
  type SocratesResolveReceipt,
  type SocratesResolveSkipped,
} from "./socrates-contract.v1.verbs";

/** A bare run calls the server at most this often: each call resolves a bounded batch. */
const RESOLVE_PENDING_CALL_LIMIT = 100;

/** An `--amend` file: the amendment's fields and no other key. */
const AmendmentFile = closedStruct(SocratesAmendmentFields.fields);

export const RESOLVE_USAGE = `Usage: eris socrates resolve [<epic> [--amend <child>=<path>]...]

Resolve one closed review Epic on the Socrates endpoint and print what it did:
'resolved <epic>: <n> applied, <m> carried over to <carry-over epic>', then
the applied, amended and carried-over entries. Resolving the same Epic again
changes nothing and prints the same receipt. --output json prints {epic,
outcome, applied, carried_over, carry_over_epic?, amended?, reporting,
contract_version}.

  <epic>                  the review Epic's identifier, as its path comment
                          prints it. Leave it out to resolve every closed review
                          Epic the endpoint has no receipt for: one line per Epic,
                          'skipped <epic>: <reason>' for an Epic left alone (still
                          open, too large, being settled, gone, or failed), and
                          'nothing to resolve' when none is left. Exits 1 only
                          when an Epic failed.
  --amend <child>=<path>  repeatable: before resolve writes the Done child
                          <child> (its identifier, as the Epic lists it),
                          apply the edit in the JSON file <path>:
                            {"title"?: <text>, "statement"?: <text>,
                             "target"?: ${SOCRATES_AMEND_TARGETS.join(" | ")},
                             "source_comment"?: <comment id>}
                          at least one of title, statement or target (title:
                          single line <= 80 chars, dotted tokens in backticks;
                          statement: single line <= 4000 chars).
                          target reroutes the entry to Load-Bearing Decisions, Key
                          Assumptions or Practices. Only a decision a person
                          marked Done can be amended; the endpoint refuses
                          every other child before writing anything.

The endpoint applies the Done entries to the living docs, records the
Canceled ones as rejected and moves every open entry to a new carry-over
Epic. It refuses an Epic that is still open.

Sign in first with 'eris login'.
`;

const refusalFix = (status: number): string | undefined => {
  if (status === 404) return "check the Epic's identifier: the Epic's Socrates comment prints the command to run";
  if (status === 422) return "fix the --amend the message names, then run the command again; dropping it files the Done decision unedited, and a decision that needs the edit must be corrected first";
  if (status === 409) return "follow the step named above (resolve also needs the review Epic closed in Linear), then run the command again";
  return undefined;
};

const badResponseFix = (status: number): string | undefined =>
  status === 404 ? `this endpoint does not serve ${SOCRATES_ROUTES.resolve.path}: update the server, or check the url points at a Socrates endpoint` : undefined;

const list = (ids: readonly string[]): string => ids.map(printable).join(", ");

const AMEND_FIX = "pass --amend <child>=<path>, the file a JSON object with at least one of title, statement or target: run 'eris socrates resolve --help'";

/** Each `--amend <child>=<path>`: the child, and the edit its JSON file holds. */
async function readAmendments(ctx: VerbContext, deps: SocratesDeps, args: readonly string[]): Promise<SocratesResolveAmendment[]> {
  const amendments: SocratesResolveAmendment[] = [];
  for (const arg of args) {
    const at = arg.indexOf("=");
    const child = at < 0 ? "" : arg.slice(0, at).trim();
    const path = at < 0 ? "" : arg.slice(at + 1).trim();
    if (child === "" || path === "") fail(ctx, "socrates-amend-invalid", `--amend '${printable(arg)}' is not <child>=<path>`, AMEND_FIX);
    if (amendments.some((a) => a.child === child)) fail(ctx, "socrates-amend-invalid", `${printable(child)} is amended twice`, "merge the edits into one file per child");
    let text = "";
    try {
      text = await (deps.readFile ?? ((p) => Bun.file(p).text()))(path);
    } catch (err) {
      fail(ctx, "socrates-amend-invalid", `cannot read ${printable(path)}: ${printable((err as Error).message)}`, AMEND_FIX);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      fail(ctx, "socrates-amend-invalid", `${printable(path)} is not JSON`, AMEND_FIX);
    }
    const fields = decode(AmendmentFile, raw);
    if (!fields.ok) {
      const why = fields.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`).join("; ");
      fail(ctx, "socrates-amend-invalid", `${printable(path)} is not an amendment (${printable(why)})`, AMEND_FIX);
    }
    if (fields.value.title !== undefined) {
      checkEntryTitle(ctx, fields.value.title, "socrates-amend-invalid", `${printable(path)}: `);
    }
    if (fields.value.statement !== undefined) {
      checkEntryStatement(ctx, fields.value.statement, "socrates-amend-invalid", `${printable(path)}: `);
    }
    amendments.push({ child, ...fields.value });
  }
  return amendments;
}

export async function runResolve(args: string[], ctx: VerbContext, deps: SocratesDeps = {}): Promise<number> {
  const a = readArgs(plugin.rows, "socrates resolve", args, ctx, { help: RESOLVE_USAGE });
  if (a === null) return 0;
  const [epic] = a.pos;
  if (epic === undefined) return runResolvePending(ctx, deps, a.flags["--amend"] ?? []);
  if (!decode(SocratesResolveRequest.fields.epic, epic).ok) {
    fail(ctx, "socrates-flag-required", `not an Epic identifier: '${shownWord(epic)}'`, "eris socrates resolve <epic>: the closed Epic's Socrates comment prints the exact command");
  }

  const amendments = await readAmendments(ctx, deps, a.flags["--amend"] ?? []);
  const parsed = decode(SocratesResolveRequest, {
    schema_version: SOCRATES_CONTRACT_VERSION,
    epic,
    ...(amendments.length === 0 ? {} : { amendments }),
  });
  if (!parsed.ok) {
    const why = parsed.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    fail(ctx, "socrates-amend-invalid", `the amendments do not fit the contract (${printable(why)})`, AMEND_FIX);
  }

  const leaked = scanStrings(parsed.value);
  if (leaked.length > 0) fail(ctx, "socrates-secret-detected", `a secret was found in the resolve request (${leaked.map((h) => h.rule).join(", ")}); nothing was sent`, "remove it from <epic> or the --amend files; this check cannot be overridden");

  const endpoint = await socratesEndpoint(ctx, deps);
  const receipt = await postSocrates(ctx, deps, endpoint, {
    path: SOCRATES_ROUTES.resolve.path,
    body: parsed.value,
    decoder: SocratesResolveResponse,
    subject: `the resolve of ${printable(epic)}`,
    refusalFix,
    badResponseFix,
  });

  // A server that predates amendments ignores the field and writes the filed text: fail rather
  // than report an edit that never landed. A child named by its uuid is counted, not matched.
  if (amendments.length > 0 && receipt.outcome === "resolved") {
    const named = receipt.amended ?? [];
    const missing = amendments.filter((am) => !named.includes(am.child)).map((am) => am.child);
    if (missing.length > 0 && named.length < amendments.length) {
      fail(ctx, "socrates-amend-ignored", `the endpoint resolved ${printable(receipt.epic)} without applying the amendment to ${list(missing)}`, "an endpoint that predates amendments ignores them (update the server); otherwise the entry's sub-issue names why its write was refused. The Epic is resolved, so fix the entries in the living doc by hand");
    }
  }

  if (ctx.format === "json") {
    ctx.stdout.write(`${JSON.stringify(receipt)}\n`);
    return 0;
  }
  ctx.stdout.write(receiptText(receipt));
  return 0;
}

/** One receipt as its text lines. */
function receiptText(receipt: SocratesResolveReceipt): string {
  const id = printable(receipt.epic);
  if (receipt.outcome === "queued") return `queued ${id}: the server resolves it in the background\n`;
  const to = receipt.carry_over_epic === undefined ? "" : ` to ${printable(receipt.carry_over_epic)}`;
  let out = `resolved ${id}: ${receipt.applied.length} applied, ${receipt.carried_over.length} carried over${to}\n`;
  if (receipt.applied.length > 0) out += `  applied: ${list(receipt.applied)}\n`;
  if (receipt.amended !== undefined && receipt.amended.length > 0) out += `  amended: ${list(receipt.amended)}\n`;
  if (receipt.carried_over.length > 0) out += `  carried over: ${list(receipt.carried_over)}\n`;
  return out;
}

const SKIP_TEXT: Readonly<Record<SocratesResolveSkipped["reason"], string>> = {
  open: "still open in Linear",
  too_large: "too many sub-issues for one resolve",
  settling: "another resolve is settling it",
  not_found: "not found in Linear",
  failed: "the resolve failed",
};

/** `eris socrates resolve` with no Epic: the server resolves every closed Epic it has no receipt for. */
async function runResolvePending(ctx: VerbContext, deps: SocratesDeps, amendFlags: readonly string[]): Promise<number> {
  if (amendFlags.length > 0) fail(ctx, "socrates-flag-required", "--amend needs an <epic>: an amendment edits a child of one Epic", "eris socrates resolve <epic> --amend <child>=<path>");
  const parsed = decode(SocratesResolvePendingRequest, { schema_version: SOCRATES_CONTRACT_VERSION });
  if (!parsed.ok) fail(ctx, "socrates-bad-response", "the bare resolve request does not fit the contract", "update eris");
  const endpoint = await socratesEndpoint(ctx, deps);

  const resolved: SocratesResolveReceipt[] = [];
  const skipped = new Map<string, SocratesResolveSkipped>();
  let more = false;
  for (let call = 0; call < RESOLVE_PENDING_CALL_LIMIT; call++) {
    const result = await postSocrates(ctx, deps, endpoint, {
      path: SOCRATES_ROUTES.resolve_pending.path,
      body: parsed.value,
      decoder: SocratesResolvePendingResponse,
      subject: "the resolve of every closed review Epic",
      refusalFix: (status) => (status === 409 ? "follow the step named above, then run the command again" : undefined),
      badResponseFix,
    });
    resolved.push(...result.resolved);
    for (const s of result.skipped) skipped.set(s.epic, s);
    more = result.more;
    // A call that resolved nothing leaves the same Epics first in line: stop rather than ask again.
    if (!more || result.resolved.length === 0) break;
  }
  const left = [...skipped.values()].filter((s) => !resolved.some((r) => r.epic === s.epic));

  if (ctx.format === "json") {
    ctx.stdout.write(`${JSON.stringify({ resolved, skipped: left, more, contract_version: SOCRATES_CONTRACT_VERSION })}\n`);
  } else if (resolved.length === 0 && left.length === 0) {
    ctx.stdout.write("nothing to resolve\n");
  } else {
    let out = resolved.map(receiptText).join("");
    for (const s of left) out += `skipped ${printable(s.epic)}: ${SKIP_TEXT[s.reason]}\n`;
    ctx.stdout.write(out);
  }
  if (more) ctx.stderr.write("more closed review Epics remain: run the command again\n");
  const failed = left.filter((s) => s.reason === "failed");
  if (failed.length > 0) {
    fail(ctx, "socrates-resolve-failed", `the endpoint could not resolve ${list(failed.map((s) => s.epic))}`, "run the command again; an Epic that fails again needs the endpoint's logs");
  }
  return 0;
}
