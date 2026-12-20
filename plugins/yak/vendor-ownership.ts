/**
 * vendor-ownership.ts — the check `--vendor` makes before a report leaves the machine.
 *
 * `--vendor` files into the vendor's tracker, the place eris and its harness are fixed. A report
 * about a repo's own skills, prompt templates or helper CLIs filed there reaches people who cannot
 * fix it, and the caller's own tracker never sees it. The CLI cannot inspect the surface a report
 * is about, so it asks the report to name it: the word `eris` must appear in the summary, body,
 * evidence or repro (an `eris` verb, or a path under `~/.eris/`). Naming it is the caller's
 * statement that the obstacle is eris's. Nothing else widens the check.
 */

// A `…Slug`-named union: `tests/errors-doc.test.ts` requires a docs/ERRORS.md heading per member.
export type VendorOwnershipSlug = "yak-vendor-unowned";

const NAMES_ERIS = /\beris\b/i;

/** The texts a report carries, as the caller wrote them. */
export interface VendorReportText {
  readonly summary: string;
  readonly body: string;
  readonly evidence?: string;
  readonly repro?: string;
}

/** True when any of the report's texts names eris as a word (`eris config`, `~/.eris/harness/...`), not inside another word. */
export function namesErisSurface(text: VendorReportText): boolean {
  return [text.summary, text.body, text.evidence, text.repro].some((t) => t !== undefined && NAMES_ERIS.test(t));
}

export const VENDOR_UNOWNED_REASON =
  "--vendor files into the eris vendor's tracker, and this report never names eris: not an eris verb, not a path under ~/.eris/";
export const VENDOR_UNOWNED_FIX =
  "if the obstacle is your repo's own skill, prompt template, script or CLI, drop --vendor so it files into your org's tracker; if it is eris or a file under ~/.eris/harness, name that verb or path in --summary or --body";
