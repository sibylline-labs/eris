/**
 * export-review.ts — `eris socrates export-review [--project <name>] [--out <path>] [--public]`,
 * loaded only when it dispatches (./submit.ts routes the group).
 *
 * Reads Canon and the project's Load-Bearing Decisions (or only the project's Load-Bearing Decisions
 * under `--public`, excluding org-wide private Canon), and compiles their active entries into review
 * criteria (`eris/socrates-core`): the delimited block on stdout, the same block written into `--out`,
 * or `{criteria}` under `--output json`.
 *
 * `--check` compares instead of writing: exit 0 when `--out` already holds the compiled block, else
 * `socrates-export-drifted` (exit 1), so CI can hold a repo's criteria to its living docs.
 *
 * Invariants:
 *   - `--check` never writes, and needs `--out`.
 *   - `--public` never fetches or emits org-wide Canon: only the project's Load-Bearing Decisions
 *     are read, with hashes omitted and private links/keys/labels deterministically scrubbed.
 *   - All or nothing except an absent project `lbd` doc (HTTP 404 `socrates_doc_not_found`), which
 *     warns (`socrates-doc-unavailable`) and exports Canon alone (or an empty project-decisions
 *     block under `--public`): any other refusal, a missing `canon` doc in private mode, or a doc
 *     with no section in force writes and prints nothing, so an outage never empties a repo's
 *     criteria.
 *   - Only the block between the markers of `--out` changes, and the file is written only when it does.
 *   - Doc text is stripped of terminal controls before it is compiled.
 */

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { scanStrings } from "eris/outbound-scan";
import { activeEntries, compileReviewSection, REVIEW_BEGIN, reviewCriteria, spliceReviewSection, type ReviewEntry } from "eris/socrates-core";
import { readArgs, renderWarnLines, type VerbContext } from "../../src/cli/plugin";
import { fail, printable, printableMarkdown, refuse, type SocratesCall, type SocratesDeps, sendSocrates, socratesEndpoint } from "./client";
import { decode } from "./decode";
import plugin from "./index";
import type { SocratesProblem } from "./socrates-contract.v1";
import { SOCRATES_ROUTES, SocratesConsultRequest, SocratesConsultResponse, type SocratesConsultResult } from "./socrates-contract.v1.verbs";

export const EXPORT_REVIEW_USAGE = `Usage: eris socrates export-review [--project <name>] [--out <path> [--check]] [--public]

Compile the active entries of Canon and the project's Load-Bearing Decisions into review criteria.
Superseded entries are left out. The same docs always give the same text.

  --project <name>   the enrolled project; required when the org enrols several
  --out <path>       write the block into this file (such as REVIEW.md), between its
                     '<!-- socrates-review:begin -->' and '<!-- socrates-review:end -->' lines;
                     the rest of the file is kept, and a missing file is created
  --check            with --out, write nothing: exit 0 when the file already holds the
                     compiled block, exit 1 (socrates-export-drifted) when it differs,
                     lacks the markers or is missing
  --public           export only the project's Load-Bearing Decisions (excluding org-wide
                     Canon), omit entry hashes and deterministically scrub private links,
                     tracker keys and internal labels so the block is safe to commit in a
                     public repository; pass --public with --check as well

Without --out the block is printed. --output json prints {criteria: [{name, instructions}], omitted}
instead of the block; each criterion fits Linear's review criterion fields.

Sign in first with 'eris login'.
`;

const FIX_REFUSAL = "pass --project <name> (the detail lists the enrolled projects); both Canon and the project's Load-Bearing Decisions must be readable";
const FIX_REFUSAL_PUBLIC = "pass --project <name> (the detail lists the enrolled projects); the project's Load-Bearing Decisions must be readable";

/** Whether a refusal means the living doc has not been created in Linear yet (distinct from a missing project or outage). */
const isDocNotFound = (problem: SocratesProblem): boolean =>
  problem.status === 404 && (problem.code === "socrates_doc_not_found" || problem.detail.includes("(socrates_doc_not_found)"));

export async function runExportReview(args: string[], ctx: VerbContext, deps: SocratesDeps = {}): Promise<number> {
  const a = readArgs(plugin.rows, "socrates export-review", args, ctx, { help: EXPORT_REVIEW_USAGE });
  if (a === null) return 0;
  const usage = "eris socrates export-review [--project <name>] [--out <path> [--check]] [--public]";
  const project = a.flags["--project"];
  const out = a.flags["--out"];
  const check = a.flags["--check"] === true;
  const isPublic = a.flags["--public"] === true;
  if (check && typeof out !== "string") fail(ctx, "socrates-flag-required", "--check compares against a file and needs --out <path>", usage);

  const docs = isPublic ? (["lbd"] as const) : (["canon", "lbd"] as const);
  const requests = docs.map((doc) => {
    const parsed = decode(SocratesConsultRequest, { doc, ...(typeof project === "string" ? { project } : {}) });
    if (!parsed.ok) fail(ctx, "socrates-flag-required", `not a project name: ${printable(parsed.issues.map((i) => i.message).join(", "))}`, usage);
    return parsed.value;
  });
  const leaked = scanStrings(requests[0]);
  if (leaked.length > 0) fail(ctx, "socrates-secret-detected", `a secret was found in the arguments (${leaked.map((h) => h.rule).join(", ")}); nothing was sent`, "pass the project's name; this check cannot be overridden");

  const endpoint = await socratesEndpoint(ctx, deps);
  let canon: ReviewEntry[] = [];
  let decisions: ReviewEntry[] = [];
  for (const request of requests) {
    const call: SocratesCall<SocratesConsultResult> = {
      method: "GET",
      path: SOCRATES_ROUTES.consult.path,
      query: { doc: request.doc, ...(request.project === undefined ? {} : { project: request.project }) },
      decoder: SocratesConsultResponse,
      subject: `the ${request.doc} doc`,
      refusalFix: () => (isPublic ? FIX_REFUSAL_PUBLIC : FIX_REFUSAL),
    };
    const outcome = await sendSocrates(ctx, deps, endpoint, call);
    if (outcome.kind !== "reply") {
      if (request.doc === "lbd" && isDocNotFound(outcome.problem)) {
        const fallback = isPublic ? "exporting an empty project-decisions block" : "exporting Canon alone";
        ctx.stderr.write(renderWarnLines(`lbd is unavailable (HTTP 404 ${printable(outcome.problem.code)}): ${printable(outcome.problem.detail)} — ${fallback}`, "socrates-doc-unavailable"));
        continue;
      }
      refuse(ctx, outcome.problem, call);
    }
    if (outcome.reply.doc !== request.doc) fail(ctx, "socrates-bad-response", `asked for the ${request.doc} doc and the endpoint answered with the ${printable(outcome.reply.doc)} doc`, "check the url points at a Socrates endpoint");
    const entries = activeEntries(printableMarkdown(outcome.reply.markdown));
    if (entries === null) fail(ctx, "socrates-export-refused", `the ${request.doc} doc has no section in force (every '##' section is '## Superseded' or '## Open conflicts', or there is none); nothing was written`, "add a '##' section such as '## Current' to the doc in Linear");
    if (request.doc === "canon") canon = entries;
    else decisions = entries;
  }

  const sources = { canon, decisions };
  const compileOpts = isPublic ? { public: true } : undefined;
  const { section, omitted } = compileReviewSection(sources, compileOpts);

  if (typeof out === "string") {
    const path = resolve(deps.cwd ?? process.cwd(), out);
    const refused = (why: string, fix: string): never => fail(ctx, "socrates-export-refused", `${printable(out)} ${why}; nothing was written`, fix);
    let existing = "";
    try {
      existing = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(path));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") refused("cannot be read as UTF-8 text", "pass a readable UTF-8 file");
    }
    const next = spliceReviewSection(existing, section) ?? refused("has unpaired, repeated or reordered socrates-review markers", "keep exactly one begin line followed by one end line, or delete both");
    if (check) {
      if (next !== existing) {
        const expectedSource = isPublic ? "the project's public decisions" : "Canon and the project's decisions";
        const why = existing === "" ? "is missing or empty" : existing.includes(REVIEW_BEGIN) ? `holds a block that differs from ${expectedSource}` : "has no socrates-review block";
        const publicFlag = isPublic ? " --public" : "";
        fail(ctx, "socrates-export-drifted", `${printable(out)} ${why}; nothing was written`, `run 'eris socrates export-review${publicFlag} --out ${printable(out)}' without --check and commit the result`);
      }
      ctx.stderr.write(`fresh ${printable(out)}\n`);
      return 0;
    }
    if (next !== existing) {
      try {
        await writeFile(path, next);
      } catch {
        refused("cannot be written", "pass a writable path in an existing directory");
      }
    }
    ctx.stderr.write(`${next === existing ? "unchanged" : "wrote"} ${printable(out)}\n`);
  }

  if (omitted > 0) ctx.stderr.write(renderWarnLines(`${omitted} entries did not fit the REVIEW.md section and are not listed in it`, "socrates-export-truncated"));
  if (ctx.format === "json") ctx.stdout.write(`${JSON.stringify({ criteria: reviewCriteria(sources, compileOpts), omitted })}\n`);
  else if (typeof out !== "string") ctx.stdout.write(section);
  return 0;
}
