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
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
export declare const DOC_USAGE = "Usage: eris socrates settings doc [--project <name>]\n       eris socrates settings doc <slot> --doc <id> [--prefix <KEY>] [--project <name>]\n       eris socrates settings doc <slot> --clear [--project <name>]\n\nShow which existing Linear documents an enrolled project's living-doc slots read and write, or bind\none (an org admin's). <slot> is one of one_pager, lbd, ka, retro, practices. A bound slot is read by\n'eris socrates consult' and receives resolved entries under its '## Current' section, with the next\nfree number, instead of the '<Project> - <Title>' document Socrates would create. Clear the binding\nto go back to the default.\n\n  <slot>            the living doc to bind\n  --doc <id>        the Linear document id; it must be readable in the workspace and not already bound\n  --prefix <KEY>    the entry-ID key new entries carry, such as PLAT; omit it for the project's initials\n  --clear           remove the binding\n  --project <name>  the enrolled project; required when the org enrols several\n\nPrints 'lbd: <doc id> (prefix M)' per binding. --output json prints {docs: [{project, slot, doc_id,\nentry_prefix}], contract_version}, or for a write the receipt {project, slot, binding, contract_version}.\n\nSign in first with 'eris login'.\n";
/** `settings doc`. */
export declare function runDoc(args: string[], ctx: VerbContext, deps: SocratesDeps): Promise<number>;
