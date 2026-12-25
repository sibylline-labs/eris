/**
 * The TPM audit's Day-0 contract (`plugins/tpm/contract.ts`) and its fakes (`plugins/tpm/fakes.ts`):
 * the snapshot every read adapter fills, the findings the pure checks return and the report the CLI
 * prints. Unreadable input never decodes, so it can never be audited into "0 findings".
 */

import { describe, expect, it } from "bun:test";
import * as Result from "effect/Result";
import {
  decodeTpmAuditReport,
  decodeTpmAuditSnapshot,
  decodeTpmFinding,
  TPM_BUCKETS,
  TPM_CHECKS,
  TPM_LIMITS,
  tpmAuditExit,
} from "../plugins/tpm/contract";
import { fakeFinding, fakeInitiative, fakeProject, fakeReport, fakeRepo, fakeSnapshot } from "../plugins/tpm/fakes";

const refused = (r: Result.Result<unknown, unknown>): boolean => Result.isFailure(r);

describe("TpmAuditSnapshot", () => {
  // admits: integration: a fake that the decoder refuses (or that loses a field on the way through) makes every downstream engine test pass against a shape no adapter can produce; observed as the decoded value equalling the fake.
  it("every fake round-trips the decoder unchanged", () => {
    const snapshot = fakeSnapshot({
      initiatives: [fakeInitiative()],
      projects: [fakeProject({ transitions: [{ to: "started", at: "2026-12-01T09:00:00.000Z" }] })],
      repos: [fakeRepo({ visibility: "public" })],
      skipped_legs: [{ leg: "socrates", reason: "not signed in" }],
    });
    const decoded = decodeTpmAuditSnapshot(snapshot);
    expect(Result.isSuccess(decoded) && decoded.success).toEqual(snapshot);
    const report = fakeReport({ findings: [fakeFinding()] });
    const back = decodeTpmAuditReport(report);
    expect(Result.isSuccess(back) && back.success).toEqual(report);
  });

  // admits: boundary-io: a malformed snapshot (from --snapshot, or a drifted gateway reply) decodes and is audited as clean; observed as a refusal naming the field.
  it.each([
    ["no version", (s: Record<string, unknown>) => ({ ...s, version: undefined })],
    ["a future version", (s: Record<string, unknown>) => ({ ...s, version: "tpm-audit/v9" })],
    ["a non-date taken_at", (s: Record<string, unknown>) => ({ ...s, taken_at: "yesterday" })],
    ["an unknown project state", (s: Record<string, unknown>) => ({ ...s, projects: [fakeProject({ state: "done" as never })] })],
    ["a priority above 4", (s: Record<string, unknown>) => ({ ...s, projects: [fakeProject({ priority: 5 })] })],
    ["a negative issue count", (s: Record<string, unknown>) => ({ ...s, projects: [fakeProject({ issues: { ...fakeProject().issues, done: -1 } })] })],
    ["progress above 1", (s: Record<string, unknown>) => ({ ...s, projects: [fakeProject({ progress: 1.5 })] })],
    ["an unknown skipped leg", (s: Record<string, unknown>) => ({ ...s, skipped_legs: [{ leg: "jira", reason: "x" }] })],
    ["too many projects", (s: Record<string, unknown>) => ({ ...s, projects: Array.from({ length: TPM_LIMITS.projects + 1 }, (_, i) => fakeProject({ id: `p${i}` })) })],
    ["too many repos", (s: Record<string, unknown>) => ({ ...s, repos: Array.from({ length: TPM_LIMITS.repos + 1 }, (_, i) => fakeRepo({ path: `/r/${i}` })) })],
  ])("refuses %s", (_, mutate) => {
    const r = decodeTpmAuditSnapshot(mutate(fakeSnapshot() as unknown as Record<string, unknown>));
    expect(refused(r)).toBe(true);
    if (Result.isFailure(r)) expect(r.failure.message.length).toBeGreaterThan(0);
  });

  // admits: boundary-io: a non-object (a truncated file, an HTML error page parsed as a string) decodes as an empty snapshot; observed as a refusal.
  it.each([[null], [""], [[]], [42]])("refuses the non-snapshot %j", (input: unknown) => {
    expect(refused(decodeTpmAuditSnapshot(input))).toBe(true);
  });
});

describe("TpmFinding and TpmAuditReport", () => {
  // admits: boundary-io: a finding filed under the wrong bucket or family routes an operator decision to the silent TPM-apply path; observed as a refusal when a catalogued check names another bucket or family.
  it("a catalogued check carries exactly its catalogued family and bucket", () => {
    for (const [id, { family, bucket }] of Object.entries(TPM_CHECKS)) {
      expect(Result.isSuccess(decodeTpmFinding(fakeFinding({ id, family, bucket })))).toBe(true);
      const other = TPM_BUCKETS.find((b) => b !== bucket)!;
      expect(refused(decodeTpmFinding(fakeFinding({ id, family, bucket: other })))).toBe(true);
    }
    expect(refused(decodeTpmFinding(fakeFinding({ id: "made-up-check" })))).toBe(true);
    expect(Result.isSuccess(decodeTpmFinding(fakeFinding({ id: "starvation-tail-idle", family: "execution", bucket: "tpm-apply" })))).toBe(true);
  });

  // admits: boundary-io: a report whose exit disagrees with its findings lets a CI step pass on findings, or a --strict run pass with a skipped leg; observed as tpmAuditExit and the report decode.
  it("the exit follows the findings, the skipped legs and --strict", () => {
    const leg = [{ leg: "socrates" as const, reason: "not signed in" }];
    expect(tpmAuditExit({ findings: [], skipped_legs: [], strict: false })).toBe(0);
    expect(tpmAuditExit({ findings: [fakeFinding()], skipped_legs: [], strict: false })).toBe(1);
    expect(tpmAuditExit({ findings: [], skipped_legs: leg, strict: false })).toBe(0);
    expect(tpmAuditExit({ findings: [fakeFinding()], skipped_legs: leg, strict: true })).toBe(2);
    expect(refused(decodeTpmAuditReport({ ...fakeReport({ findings: [fakeFinding()] }), exit: 0 }))).toBe(true);
    expect(refused(decodeTpmAuditReport({ ...fakeReport({ skipped_legs: leg, strict: true }), exit: 0 }))).toBe(true);
  });
});
