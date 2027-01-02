# Auth surface: pattern-class vocabulary

Repo-local addendum for the `auth` risk surface declared in `gates.yaml`
(`schema: gates-policy@2`): the code that decides whether an agent may pass a
one-way door without a human, verifies human-only grants, binds review and
audit evidence to a commit head, and enforces monotone governance bars across
`plugins/gate/` (`unlock.ts`, `landing.ts`, `git.ts`, `contained.ts`, `tier-one.ts`, `ci.ts`, `ledger.ts`,
`surface-lock.ts`, `monotone.ts`, `remediate.ts`, `remediate-run.ts`, `surfaces.ts`,
`registry.ts`) and `packages/gates-contract/src/` (`review-report.ts`,
`remediate.ts`, `signoff.ts`, `grants.ts`, `active.ts`, `surfaces-eval.ts`,
`surfaces.ts`, `monotone.ts`, `routing.ts`, `ratchet.ts`, `receipt.ts`). Class IDs use the
prefix `AU`.

Add a class only by appending a new section at the end (`docs/GATE.md#monotone`).

## AU1: Fail-open on an unreadable or unverifiable input

**Shape:** a receipt, surface policy, doctrine document, git result, or review
report that cannot be read, decoded, or verified is treated as absent, empty,
or passing instead of refusing.

**Why it kills:** an outage, a malformed file, or a tampered record turns into
`not-needed` or `unlocked`, letting a one-way door pass with no verified
evidence.

**Concrete fingerprint:** a `catch`, `?? []`, `=== null ? ...`, or
`kind !== "ok"` arm on the decision path that returns a pass, `not-needed`, or
an empty list on a read failure; a decode error mapped to "no registry" or
"no surfaces crossed".

**Typical severity:** blocking.

**Check mode:** judgement (read every error arm on the decision path).

## AU2: A doctrine, blank, or machine grant accepted where a human grant is required

**Shape:** a check that requires a human `--authorized` grant accepts
`doctrine:<posture>`, `repo:<slug>`, a blank string, a whitespace or case
variant of a machine prefix, or no grant at all.

**Why it kills:** an agent signs a surface lock lift, a monotone widening, a
remediation hand-off clear, or a door sign-off that only a human administrator
may authorize.

**Concrete fingerprint:** a grant compared via `startsWith`, `includes`, or
bare truthiness rather than `isHumanGrant` (`packages/gates-contract/src/grants.ts`);
a new grant-gated write that skips `isHumanGrant`.

**Typical severity:** blocking.

**Check mode:** judgement, plus `rg 'authorized' plugins/gate packages/gates-contract/src`
for every grant read.

## AU3: Evidence not bound to the head or diff it authorizes

**Shape:** a receipt or review report counts for a commit head it was not
recorded at: the binding tolerance widens beyond note files (`NOTE_PREFIX`) and
the merges of a verified target that `docs/GATE.md#merges-of-the-base` allows, a
head or diff comparison is skipped when it cannot be computed, or local `HEAD`
is read where an explicit `--head-sha` was supplied.

**Why it kills:** a review of one diff authorizes a different diff; a commit
pushed after review merges unreviewed authorization changes.

**Concrete fingerprint:** edits to `boundToHead` (`plugins/gate/unlock.ts`),
`commitBoundToHead` or `NOTE_PREFIX` (`plugins/gate/git.ts`),
`gateBoundToHead`, `unjudgedCrossing` or `MERGE_CARRIED_GATES`
(`plugins/gate/landing.ts`), `carriedReview` (`plugins/gate/unlock.ts`) or the
`surfaceReviewGap` it asks (`plugins/gate/landing.ts`), a `Landing` whose tip neither `--pr` nor the CI
event verified, or
`resolveTargetHead` (`plugins/gate/artifact.ts`), or a `headSha` / `diffSha256`
left `undefined` on a path that still passes.

**Typical severity:** blocking.

**Check mode:** judgement, with a step trace (`record -> push -> check`).

## AU4: Independence collapsed

**Shape:** the reviewer, remediator, or refutation endorser may be the change
author or the original finding raiser, or `fresh_context` is no longer required.

**Why it kills:** an agent reviews, refutes, or clears its own authorization
change, reducing derived review pass to self-attestation.

**Concrete fingerprint:** edits to `independenceFailure`, `refutationHolds`, or
`unendorsedRefutations` (`packages/gates-contract/src/review-report.ts`), the
remediation actor checks (`packages/gates-contract/src/remediate.ts`), or actor
normalization that compares less strictly than before.

**Typical severity:** blocking.

**Check mode:** judgement.

## AU5: The change sets or lowers its own bar

**Shape:** the required bar is read from the candidate PR's side instead of the
merge-base, a doctrine raise replaces rather than unions with the repo floor, or
a qualifier, gate, or surface match falls through to pass.

**Why it kills:** the change under review chooses or weakens the evidence bar it
is held to.

**Concrete fingerprint:** reading the head side of a registry or policy to feed
the unlock bar; merging a raise by replacement instead of union; a qualifier
branch in `plugins/gate/unlock.ts` or `packages/gates-contract/src/routing.ts`
that falls through to pass; accepting a review report scoped to a different
surface.

**Typical severity:** blocking.

**Check mode:** judgement.

## AU6: Lock, budget, or TTL read stale, skipped, or mis-counted

**Shape:** the surface kill switch is not re-read before recording an unlock
announcement, the change budget counts receipts from before the current baseline
or from another ledger, or TTL comparison mixes units.

**Why it kills:** a locked surface still unlocks, or a surface past its change
budget or audit TTL keeps unlocking without a fresh audit.

**Concrete fingerprint:** edits to `lockState` or `countUnlocked`
(`plugins/gate/ledger.ts`), `ttlMs` (`plugins/gate/unlock.ts`), the announcement
re-read path, or `createdAt` timestamp comparisons.

**Typical severity:** major.

**Check mode:** judgement, with a step trace (concurrent announcements; lock
recorded between decide and announce).

## AU7: A widening compared as a tighten

**Shape:** the monotone comparator orders an effort level, duration, budget, or
ratchet direction wrongly, treats a rewritten path or removed rule as unchanged,
or omits a governed dimension so a wider bar reads `tighter` or `same`.

**Why it kills:** an agent widens its own governance bar without a human
`surface-widen` grant.

**Concrete fingerprint:** edits to `classifyMonotone` or `EFFORTS`
(`packages/gates-contract/src/monotone.ts`), `ttlMs` (`plugins/gate/unlock.ts`),
`packages/gates-contract/src/ratchet.ts`, vocabulary append-only checks, or the
set of compared dimensions in `plugins/gate/monotone.ts`.

**Typical severity:** blocking.

**Check mode:** judgement, plus one tighten and one widen probe per changed
dimension.

## AU8: A hard rule made configurable or bypassable

**Shape:** a non-overridable safety rule (cross-owner deploy boundary or
data-destroying effect) reads from config, doctrine, or flags, or an action
reaches the unlock decision without the facts the rule requires.

**Why it kills:** a deploy to a system another owner holds, or a destructive
effect, passes without human sign-off.

**Concrete fingerprint:** edits to `hardRule` or `DATA_DESTROYING`
(`plugins/gate/unlock.ts`), or relaxing `--target` / `--effect-kind`
requirements before `hardRule` runs.

**Typical severity:** blocking.

**Check mode:** deterministic (the constants) plus judgement.
