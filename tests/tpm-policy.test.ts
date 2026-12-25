/**
 * The doctrine `policy.tpm` block (`packages/gates-contract/src/tpm-policy.ts`): the hygiene
 * thresholds a TPM audit reads. It is additive and optional, sits beside the floors without reaching
 * them, and a malformed value fails `eris doctrine check` instead of being dropped.
 */

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Result from "effect/Result";
import { decodeResult, DoctrinePolicy, effectiveTpmPolicy, TPM_POLICY_DEFAULTS, TpmPolicy, undocumented } from "eris/gates-contract";
import { REPO, type Sandbox, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

let sb: Sandbox | undefined;
afterEach(() => {
  sb?.cleanup();
  sb = undefined;
});

/** The shipped doctrine fixture with `lines` inserted under its business-as-usual `policy:` key. */
function doctrineWith(lines: string): string {
  const fixture = readFileSync(join(REPO, "tests", "fixtures", "doctrine", "doctrine.md"), "utf8");
  const anchor = "policy:\n  profile_default: spine\n";
  if (!fixture.includes(anchor)) throw new Error("fixture lost its business-as-usual policy anchor");
  return fixture.replace(anchor, `${anchor}${lines}`);
}

describe("policy.tpm", () => {
  // admits: boundary-io: a typo in a threshold ("seven") was silently dropped by the stripping decode, so the audit ran on defaults the operator never chose; observed as check's exit 3 and the problem line naming the key.
  it("eris doctrine check refuses a malformed tpm threshold and names its key", async () => {
    sb = sandbox("eris-tpm-policy-");
    const file = join(sb.dir, "doctrine.md");
    writeFileSync(file, doctrineWith("  tpm:\n    pulse_days: seven\n"));
    const r = await sb.run(["doctrine", "check", "--file", file]);
    expect(r.status).toBe(3);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("policy.tpm.pulse_days");
  });

  // admits: boundary-io: a well-formed block is refused or its values are lost on the way to the audit; observed as check's exit 0 and the decoded values.
  it("accepts a well-formed block and keeps every value", async () => {
    sb = sandbox("eris-tpm-policy-");
    const file = join(sb.dir, "doctrine.md");
    writeFileSync(file, doctrineWith("  tpm:\n    pulse_days: 14\n    exempt_labels: [Vendor]\n"));
    expect((await sb.run(["doctrine", "check", "--file", file])).status).toBe(0);
    const decoded = decodeResult(DoctrinePolicy, { tpm: { pulse_days: 14, harmonize_min_children: 2, exempt_labels: ["Vendor"] } });
    expect(Result.isSuccess(decoded) && decoded.success.tpm).toEqual({ pulse_days: 14, harmonize_min_children: 2, exempt_labels: ["Vendor"] });
  });

  // admits: boundary-io: an out-of-range threshold (0 days, a fraction, a 10-year window, a blank or repeated label) turns every check off or on; observed at the decode.
  it.each([
    { pulse_days: 0 },
    { harmonize_days: 1.5 },
    { stale_wip_days: 3650 },
    { capture_days: -1 },
    { harmonize_min_children: 0 },
    { child_stall_minutes: 0 },
    { child_stall_minutes: 2.5 },
    { child_stall_minutes: 1441 },
    { exempt_labels: [""] },
    { exempt_labels: ["A", "A"] },
    { exempt_labels: Array.from({ length: 51 }, (_, i) => `L${i}`) },
  ])("refuses %j", (tpm) => {
    expect(Result.isFailure(decodeResult(DoctrinePolicy, { tpm }))).toBe(true);
  });

  // admits: integration: an absent block or key yields no threshold, so a consumer falls back to its own guess; observed as the documented defaults filling each gap.
  it("fills unset keys with the documented defaults", () => {
    expect(effectiveTpmPolicy(undefined)).toEqual(TPM_POLICY_DEFAULTS);
    expect(effectiveTpmPolicy({ tpm: { pulse_days: 3 } })).toEqual({ ...TPM_POLICY_DEFAULTS, pulse_days: 3 });
    expect(TPM_POLICY_DEFAULTS).toEqual({ pulse_days: 7, harmonize_days: 3, harmonize_min_children: 5, stale_wip_days: 5, capture_days: 7, exempt_labels: [], child_stall_minutes: 45 });
  });

  // admits: a field with no description ships an unexplained control (a consumer's explain lint fails on a pin bump); annotations are runtime AST values no type sees.
  it("explains every field, array items included", () => {
    expect(undocumented(TpmPolicy, "policy.tpm")).toEqual([]);
  });
});
