/**
 * policy.ts — the doctrine `policy:` contract: the structured block a `## <slug>` posture in a
 * doctrine.md carries, read by `eris doctrine check` and `gates`, and exported as JSON Schema by
 * `eris doctrine schema`. `DoctrinePolicy` composes `SignoffPolicy` (who signs each door, and
 * whether registered surfaces may unlock one-way doors) onto the base `GateDoctrinePolicy`
 * (doctrine.ts), under the names the verbs use; the ask controls (ask.ts) are re-exported here.
 */

import * as Schema from "effect/Schema";
import {
  GATE_DOOR_CLASS,
  GATE_MODES,
  GATE_RUNGS,
  GATE_U_CLASS_CEILING,
  GateCloseMode,
  GateDoctrinePolicy,
  GateEscalation,
  GateLadderClasses,
  GateMode,
  GateRemediate,
  GateRemediateScope,
  GateRemediateTrigger,
  GateRequirement,
  GateRung,
  GateSignoff,
} from "./doctrine";
import {
  GATE_CLOSE_EXPLAINS,
  GATE_EXPLAINS,
  GATE_FLOOR_GATES,
  GATE_GUARDED_CLASSES,
  GATE_REQUIREMENTS,
  GATE_U_CLASSES,
  GATE_USER_IMPACT_FLOOR,
  type GateUClass,
  signoffExplained,
} from "./explains";
import { explained } from "./explain";
import { GateSignoffPolicy, RAISE_ALL, UNLOCK_SWITCH, UnlockRaise, UnlockSwitch } from "./signoff";

export * from "./ask";
export { GATE_EXPLAINS, GATE_MODES, GateMode, RAISE_ALL, UNLOCK_SWITCH, UnlockRaise, UnlockSwitch };

export const CloseMode = GateCloseMode;
export type CloseMode = GateCloseMode;

export const Signoff = GateSignoff;
export type Signoff = GateSignoff;

const waiveExplained = explained({
  summary: "Forbidden: a doctrine posture may only raise a surface's unlock bar, never waive a repo-declared gate.",
  protects: "a doctrine posture waiving a gate that a surface in .claude/surfaces.yml requires.",
  raise: "Leave waive unset: every repo-declared unlock gate holds.",
  lower: "Never allowed: eris doctrine check refuses any signoff.waive key.",
});
const ForbiddenWaive = Schema.Unknown.annotate(waiveExplained);

/**
 * Who signs each door, and whether registered surfaces may unlock one-way doors (`unlock`,
 * default off) under the bar the repo declares plus `raise`. `waive` is typed only to be refused:
 * the decoder strips unknown keys, so an untyped waiver would vanish silently instead of failing
 * `eris doctrine check`.
 */
export const SignoffPolicy = GateSignoffPolicy.mapFields((fields) => ({
  ...fields,
  waive: Schema.optionalKey(ForbiddenWaive),
}))
  .annotate(signoffExplained)
  .check(
    Schema.makeFilter((s) => !("waive" in s), {
      expected: "no signoff.waive: doctrine only raises a surface's unlock bar, never waives a repo-declared gate",
    }),
  );
export type SignoffPolicy = typeof SignoffPolicy.Type;

export const RUNGS = GATE_RUNGS;
export const Rung = GateRung;
export type Rung = GateRung;

export const Escalation = GateEscalation;
export type Escalation = GateEscalation;

export const U_CLASSES = GATE_U_CLASSES;
export type UClass = GateUClass;

export const REQUIREMENTS = GATE_REQUIREMENTS;
export const Requirement = GateRequirement;
export type Requirement = GateRequirement;

export const USER_IMPACT_FLOOR = GATE_USER_IMPACT_FLOOR;
export const GUARDED_CLASSES = GATE_GUARDED_CLASSES;
export const FLOOR_GATES = GATE_FLOOR_GATES;
export const U_CLASS_CEILING = GATE_U_CLASS_CEILING;
export const DOOR_CLASS = GATE_DOOR_CLASS;
export const CLOSE_EXPLAINS = GATE_CLOSE_EXPLAINS;

export const RemediateTrigger = GateRemediateTrigger;
export type RemediateTrigger = GateRemediateTrigger;

export const RemediateScope = GateRemediateScope;
export type RemediateScope = GateRemediateScope;

export const Remediate = GateRemediate;
export type Remediate = GateRemediate;

export const LadderClasses = GateLadderClasses;

function withForbiddenWaive(base: typeof GateDoctrinePolicy) {
  return base
    .mapFields((fields) => ({ ...fields, signoff: Schema.optionalKey(SignoffPolicy) }))
    .annotate(base.ast.annotations ?? {});
}

export const DoctrinePolicy = withForbiddenWaive(GateDoctrinePolicy);
export type DoctrinePolicy = typeof DoctrinePolicy.Type;
