/**
 * settings-doc.ts — `eris socrates settings doc`, loaded only when `eris socrates settings` dispatches.
 *
 * Binds one living-doc slot of an enrolled project to an existing Linear document, with an optional
 * entry-ID key, or clears the binding; with no slot it lists the bindings. The server owns the
 * checks (admin only, the document must be readable in the workspace and unbound elsewhere).
 *
 * Invariants:
 *   - `<slot> --doc <id>` and `<slot> --clear` are exclusive, and `--prefix` goes only with `--doc`.
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over the body.
 *   - The reply is read only through `SocratesSettingsDocResponse` (./client.ts owns the exchange).
 */

import { scanStrings } from "eris/outbound-scan";
import { readArgs, type VerbContext } from "../../src/cli/plugin";
import { fail, postSocrates, printable, type SocratesDeps, socratesEndpoint } from "./client";
import { decode } from "./decode";
import plugin from "./index";
import { SOCRATES_CONTRACT_VERSION } from "./socrates-contract.v1";
import { SOCRATES_ROUTES, SocratesSettingsDocRequest, SocratesSettingsDocResponse } from "./socrates-contract.v1.verbs";
import { badWriteFix, json, readSettings, writeFix } from "./settings-panels";

export const DOC_USAGE = `Usage: eris socrates settings doc [--project <name>]
       eris socrates settings doc <slot> --doc <id> [--prefix <KEY>] [--project <name>]
       eris socrates settings doc <slot> --clear [--project <name>]

Show which existing Linear documents an enrolled project's living-doc slots read and write, or bind
one (an org admin's). <slot> is one of one_pager, lbd, ka, retro, practices. A bound slot is read by
'eris socrates consult' and receives resolved entries under its '## Current' section, with the next
free number, instead of the '<Project> - <Title>' document Socrates would create. Clear the binding
to go back to the default.

  <slot>            the living doc to bind
  --doc <id>        the Linear document id; it must be readable in the workspace and not already bound
  --prefix <KEY>    the entry-ID key new entries carry, such as PLAT; omit it for the project's initials
  --clear           remove the binding
  --project <name>  the enrolled project; required when the org enrols several

Prints 'lbd: <doc id> (prefix M)' per binding. --output json prints {docs: [{project, slot, doc_id,
entry_prefix}], contract_version}, or for a write the receipt {project, slot, binding, contract_version}.

Sign in first with 'eris login'.
`;

/** `settings doc`. */
export async function runDoc(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number> {
  const a = readArgs(plugin.rows, "socrates settings doc", args, ctx, { help: DOC_USAGE });
  if (a === null) return 0;
  const [slot] = a.pos;
  const doc = a.flags["--doc"];
  const prefix = a.flags["--prefix"];
  const clear = a.flags["--clear"] === true;
  const project = a.flags["--project"];
  const usage = "eris socrates settings doc [<slot> --doc <id> [--prefix <KEY>] | <slot> --clear] [--project <name>]";
  if (slot === undefined && (doc !== undefined || clear || prefix !== undefined)) fail(ctx, "socrates-flag-required", "missing <slot>", usage);
  if (doc !== undefined && clear) fail(ctx, "socrates-flag-required", "pass either --doc <id> or --clear, not both", usage);
  if (slot !== undefined && doc === undefined && !clear) fail(ctx, "socrates-flag-required", "missing --doc <id> (or --clear)", usage);
  if (prefix !== undefined && doc === undefined) fail(ctx, "socrates-flag-required", "--prefix goes with --doc", usage);

  const endpoint = await socratesEndpoint(ctx, deps);
  if (slot === undefined) {
    const r = await readSettings(ctx, deps, endpoint);
    const bound = (r.docs ?? []).filter((d) => project === undefined || d.project === project);
    if (ctx.format === "json") return json(ctx, { docs: bound, contract_version: r.contract_version });
    const names = new Map(r.enrolment.projects.map((p) => [p.id, p.name ?? p.id]));
    ctx.stdout.write(bound.length === 0 ? "no living-doc slot is bound\n" : `${bound.map((d) => `${printable(names.get(d.project) ?? d.project)} ${d.slot}: ${printable(d.doc_id)}${d.entry_prefix === null ? "" : ` (prefix ${printable(d.entry_prefix)})`}`).join("\n")}\n`);
    return 0;
  }

  const parsed = decode(SocratesSettingsDocRequest, {
    schema_version: SOCRATES_CONTRACT_VERSION,
    ...(typeof project === "string" ? { project } : {}),
    slot,
    doc_id: clear ? null : doc,
    ...(typeof prefix === "string" ? { entry_prefix: prefix } : {}),
  });
  if (!parsed.ok) fail(ctx, "socrates-flag-required", `not a slot, document id or prefix: ${printable(parsed.issues.map((i) => i.path.join(".") || i.message).join(", "))}`, usage);
  const leaked = scanStrings(parsed.value);
  if (leaked.length > 0) fail(ctx, "socrates-secret-detected", `a secret was found in the arguments (${leaked.map((h) => h.rule).join(", ")}); nothing was sent`, "pass the document's id; this check cannot be overridden");

  const receipt = await postSocrates(ctx, deps, endpoint, {
    path: SOCRATES_ROUTES.settings_doc.path,
    method: "PUT",
    body: parsed.value,
    decoder: SocratesSettingsDocResponse,
    subject: "the living-doc binding",
    refusalFix: writeFix,
    badResponseFix: badWriteFix(SOCRATES_ROUTES.settings_doc.path),
  });
  if (ctx.format === "json") return json(ctx, receipt);
  const b = receipt.binding;
  ctx.stdout.write(b === null ? `${receipt.slot} binding cleared\n` : `${receipt.slot}: ${printable(b.doc_id)}${b.entry_prefix === null ? "" : ` (prefix ${printable(b.entry_prefix)})`}\n`);
  return 0;
}
