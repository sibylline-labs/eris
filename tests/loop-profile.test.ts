/**
 * Effective work profile derivation for spine-pinning loops (plugins/loop/profile.ts): before a
 * launch brief pins `spine`, inspect the active doctrine posture's `escalate_on` and the issue's
 * `understand-scope` `--impact` receipts (v2/v3 and normalised v1), passing a `Profile:` header
 * line through `composePrompt` while leaving the org's verified loop body untouched.
 *
 * The seams: the pure helpers `pinsSpine` / `effectiveScopeImpact` / `resolveLoopProfile`, and
 * `eris loop launch` through the build's own wiring over the loopback gateway and fake `claude`
 * of tests/helpers/loop-fixture.ts.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { GATES_RECEIPTS_CONTRACT_VERSION, type GatesOrgBundle, type ListedReceipt, type Posture } from "eris/gates-contract";
import { effectiveScopeImpact, pinsSpine, resolveLoopProfile } from "../plugins/loop/profile";
import { loop, loopWorld, type LoopWorld, stopServer } from "./helpers/loop-fixture";

setDefaultTimeout(60_000);

const FOLLOW_UP_BODY =
  "1. Context: read the target issue and its open PR.\n\n" +
  "2. Work it with the `work` workflow on the **spine** profile. This loop pins the profile unless a trigger escalates it: the scope stage records `profile: spine` with `trigger: loop-pin (follow-up)`, or `profile: deep` with the trigger that held.\n";

const BAU_BUNDLE = (escalate_on: ReadonlyArray<"one-way-door" | "cross-repo-seam" | "U1" | "U2" | "U3">): GatesOrgBundle =>
  ({
    active: "business-as-usual",
    postures: {
      "business-as-usual": {
        name: "Business as usual",
        bullets: ["The default."],
        policy: { profile_default: "deep", escalate_on: [...escalate_on] },
      },
    },
    profiles: { spine: ["understand-scope", "final-gates"], deep: ["understand-scope", "define-future", "final-gates"] },
    loops: { "follow-up": FOLLOW_UP_BODY, "one-shot": "# One shot\n\nRun it.\n" },
  }) as GatesOrgBundle;

const receiptV2 = (
  id: string,
  createdAt: string,
  issue: string,
  gate: string,
  user_impact: "U0" | "U1" | "U2" | "U3",
  authorized?: string,
): ListedReceipt => ({
  id,
  createdAt,
  version: "v2",
  payload: {
    schema: "gate-receipt@v2",
    gate,
    issue,
    verdict: "PASS",
    artifact: { _tag: "file", path: "scope.md", sha256: "a".repeat(64) },
    user_impact,
    ...(authorized !== undefined ? { authorized } : {}),
    actor: "session:test",
    evidence: [],
    recorded_at: createdAt,
  },
});

const receiptV1 = (id: string, createdAt: string, issue: string, gate: string, user_impact: "U0" | "U1" | "U2" | "U3"): ListedReceipt => ({
  id,
  createdAt,
  version: "v1",
  payload: {
    schema: "gate-receipt@v1",
    gate,
    issue,
    verdict: "PASS",
    artifact: { path: "scope.md", sha256: "b".repeat(64) },
    user_impact,
    actor: "session:test",
    evidence: [],
    recorded_at: createdAt,
  },
});

const listingBody = (issue: string, receipts: ReadonlyArray<ListedReceipt>) => ({
  issue,
  receipts: receipts.map((r) => ({ comment_id: r.id, created_at: r.createdAt, marker_version: r.version, payload: r.payload })),
  invalid: 0,
  contract_version: GATES_RECEIPTS_CONTRACT_VERSION,
});

const postureOf = (escalate_on: ReadonlyArray<"one-way-door" | "cross-repo-seam" | "U1" | "U2" | "U3">): Posture => ({
  slug: "business-as-usual",
  name: "Business as usual",
  line: 1,
  section: "## business-as-usual\n",
  policy: { profile_default: "deep", escalate_on: [...escalate_on] },
  policy_sha256: "c".repeat(64),
});

let w: LoopWorld;
beforeEach(async () => {
  w = await loopWorld();
  w.issues.set("ABC-7", { state: { name: "Todo", type: "unstarted" } });
});
afterEach(() => w.close());
afterAll(() => stopServer());

const paths = () => w.seen.map((s) => `${s.method} ${s.path}`);

describe("pinsSpine", () => {
  // admits: algorithmic: regex matches spine-pinning loop wording while excluding non-pinning loops; no type enforces markdown wording.
  it("matches bodies that pin spine and ignores bodies that do not", () => {
    /** When pinsSpine misses a follow-up brief, a U3 issue gets pinned to spine; when it matches one-shot, unrelated launches hit the receipt listing: observed on each body's boolean result. */
    expect(pinsSpine(FOLLOW_UP_BODY)).toBe(true);
    expect(pinsSpine("Work it with the `work` workflow on the **spine** profile unless escalated.")).toBe(true);
    expect(pinsSpine("Record `profile: spine` with `trigger: loop-pin (linear-start)`.")).toBe(true);
    expect(pinsSpine("# One shot\n\nRun on policy.profile_default.\n")).toBe(false);
    expect(pinsSpine("# Fixer\n\nFix it.\n")).toBe(false);
  });
});

describe("effectiveScopeImpact", () => {
  // admits: algorithmic: oldest-first server-time fold with guarded-lowering enforcement and v1/v2 decoding; no type enforces receipt ordering or grant rules.
  it("orders by server createdAt, ignores invalid and other-gate rows, normalises v1, and enforces human grants for guarded lowerings", () => {
    /** When receipts fold out of order, accept ungranted U3->U1 lowerings, or fail on legacy v1 rows, a follow-up brief picks the wrong profile: observed on the returned class. */
    const issue = "ABC-7";
    expect(effectiveScopeImpact(issue, [])).toBeUndefined();
    expect(
      effectiveScopeImpact(issue, [
        { id: "bad", createdAt: "2026-11-18T10:00:00.000Z", version: "v2", payload: { broken: true } },
        receiptV2("other-gate", "2026-11-18T10:01:00.000Z", issue, "final-gates", "U3"),
        receiptV2("other-issue", "2026-11-18T10:02:00.000Z", "ABC-8", "understand-scope", "U3"),
      ]),
    ).toBeUndefined();

    expect(effectiveScopeImpact(issue, [receiptV1("v1", "2026-11-18T10:00:00.000Z", issue, "understand-scope", "U3")])).toBe("U3");

    // Out-of-order array: ungranted lowering from U3 to U1 must keep U3.
    expect(
      effectiveScopeImpact(issue, [
        receiptV2("later-ungranted", "2026-11-18T11:00:00.000Z", issue, "understand-scope", "U1"),
        receiptV2("earlier-u3", "2026-11-18T10:00:00.000Z", issue, "understand-scope", "U3"),
      ]),
    ).toBe("U3");

    // Human grant allows lowering U3 to U1.
    expect(
      effectiveScopeImpact(issue, [
        receiptV2("earlier-u3", "2026-11-18T10:00:00.000Z", issue, "understand-scope", "U3"),
        receiptV2("later-granted", "2026-11-18T11:00:00.000Z", issue, "understand-scope", "U1", "Dan asked: downgrade impact"),
      ]),
    ).toBe("U1");
  });
});

describe("resolveLoopProfile", () => {
  // admits: algorithmic: keeps spine base against profile_default deep when no escalate_on U-class matches, and escalates to deep when one matches; no type enforces the pin precedence.
  it("escalates to deep on matching escalate_on class and keeps spine when no trigger matches", () => {
    /** When profile_default: deep overrides a follow-up loop's spine pin for U1 issues, every routine follow-up escalates; when U3 fails to escalate, the run re-derives deep: observed on the derived profile and line. */
    const posture = postureOf(["one-way-door", "U2", "U3"]);
    const u3 = resolveLoopProfile("ABC-7", posture, [receiptV2("r1", "2026-11-18T10:00:00.000Z", "ABC-7", "understand-scope", "U3")]);
    expect(u3).toMatchObject({ profile: "deep", uClass: "U3", escalated: true, posture: "business-as-usual", triggers: ["U2", "U3"] });
    expect(u3!.line).toBe("deep — understand-scope U3 matches doctrine escalate_on (U3) in business-as-usual; do not pin spine.");

    const u1 = resolveLoopProfile("ABC-7", posture, [receiptV2("r1", "2026-11-18T10:00:00.000Z", "ABC-7", "understand-scope", "U1")]);
    expect(u1).toMatchObject({ profile: "spine", uClass: "U1", escalated: false, posture: "business-as-usual", triggers: ["U2", "U3"] });
    expect(u1!.line).toBe("spine — understand-scope U1 does not match doctrine escalate_on (U2, U3) in business-as-usual; spine pin holds.");

    expect(resolveLoopProfile("ABC-7", posture, [])).toBeNull();
    expect(resolveLoopProfile("ABC-7", postureOf(["one-way-door"]), [receiptV2("r1", "2026-11-18T10:00:00.000Z", "ABC-7", "understand-scope", "U3")])).toBeNull();
  });
});

describe("eris loop launch effective profile", () => {
  // admits: integration: end-to-end launch over loopback HTTP reads /v1/gates/receipts and injects Profile: before the org body without mutating the body.
  it("adds Profile: deep to a follow-up prompt when understand-scope is U3 and doctrine escalate_on includes U3", async () => {
    /** When launch skips profile derivation on a U3 follow-up, the spawned prompt pins spine with no override line: observed on the fake claude prompt and the receipt request. */
    w.setBundle(BAU_BUNDLE(["one-way-door", "cross-repo-seam", "U2", "U3"]));
    w.refuse.set("GET /v1/gates/receipts", () =>
      Response.json(listingBody("ABC-7", [receiptV2("r1", "2026-11-18T10:00:00.000Z", "ABC-7", "understand-scope", "U3")])),
    );
    const r = await loop(w, ["launch", "follow-up", "abc-7", "--cwd", w.repo, "--model", "sonnet"]);
    expect([r.rc, r.stderr]).toEqual([0, ""]);
    expect(paths()).toContain("GET /v1/gates/receipts");
    const prompt = w.calls()[0]![1]!;
    expect(prompt).toContain("\nProfile: deep — understand-scope U3 matches doctrine escalate_on (U3) in business-as-usual; do not pin spine.\nClaim: ");
    expect(prompt).toEndWith(`\n\n${FOLLOW_UP_BODY}`);
  });

  // admits: integration: launch derives Profile: deep for unclaimed follow-up without touching /v1/linear/.
  it("derives Profile: deep on an --unclaimed follow-up launch without writing tracker state", async () => {
    /** When --unclaimed skips receipt derivation, an unclaimed follow-up on a U3 issue gets no Profile: deep line: observed on the spawned prompt and empty /v1/linear/ log. */
    w.setBundle(BAU_BUNDLE(["one-way-door", "U3"]));
    w.refuse.set("GET /v1/gates/receipts", () =>
      Response.json(listingBody("ABC-7", [receiptV2("r1", "2026-11-18T10:00:00.000Z", "ABC-7", "understand-scope", "U3")])),
    );
    const r = await loop(w, ["launch", "follow-up", "abc-7", "--cwd", w.repo, "--model", "sonnet", "--unclaimed"]);
    expect([r.rc, r.stderr]).toEqual([0, ""]);
    expect(paths().filter((p) => p.includes("/v1/linear/"))).toEqual([]);
    expect(w.calls()[0]![1]).toContain("\nProfile: deep — understand-scope U3 matches doctrine escalate_on (U3) in business-as-usual; do not pin spine.\nHand-back: ");
  });

  // admits: integration: skips receipt fetch when escalate_on carries no U-class, and warns with slug without aborting when receipt fetch fails.
  it("skips receipt reads when escalate_on has no U-class, and warns (exit 0) when receipt fetch fails", async () => {
    /** When launch hits /v1/gates/receipts needlessly it adds latency to every launch; when a transient 503 aborts launch, no follow-up can start: observed on the request log, stderr and prompt. */
    w.setBundle(BAU_BUNDLE(["one-way-door"]));
    const noU = await loop(w, ["launch", "follow-up", "abc-7", "--cwd", w.repo, "--model", "sonnet", "--unclaimed"]);
    expect([noU.rc, noU.stderr]).toEqual([0, ""]);
    expect(paths()).not.toContain("GET /v1/gates/receipts");
    expect(w.calls()[0]![1]).not.toContain("\nProfile: ");

    const w2 = await loopWorld();
    try {
      w2.issues.set("ABC-7", { state: { name: "Todo", type: "unstarted" } });
      w2.setBundle(BAU_BUNDLE(["U3"]));
      w2.refuse.set("GET /v1/gates/receipts", () => Response.json({ type: "about:blank", status: 503, code: "unavailable" }, { status: 503 }));
      const failed = await loop(w2, ["launch", "follow-up", "abc-7", "--cwd", w2.repo, "--model", "sonnet"]);
      expect(failed.rc).toBe(0);
      expect(failed.stderr).toContain("WARN eris loop: could not read receipts for ABC-7 to derive effective profile: ");
      expect(w2.calls()[0]![1]).not.toContain("\nProfile: ");
    } finally {
      w2.close();
    }
  });
});
