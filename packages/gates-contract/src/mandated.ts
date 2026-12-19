/**
 * mandated.ts — the org's policy floor (`bundle.mandated`): what no posture, team, project or
 * repository override may fall below. Shape only: the gateway clamps a policy to the floor when it
 * resolves one (`GET /v1/gates/policy/resolve`), and nothing here restates how.
 */

import * as Schema from "effect/Schema";
import { GATE_LIFT_CLASS, GateCeilings, GateEscalation, GateRequirement } from "./doctrine";
import { GateName } from "./profile";
import { ReviewPolicy } from "./routing-schema";
import { UnlockRaise } from "./signoff";

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const kebabKeyed = (expected: string) => Schema.makeFilter((r: Readonly<Record<string, unknown>>) => Object.keys(r).every((k) => KEBAB.test(k)), { expected });
const Gates = Schema.Record(Schema.String, Schema.Literals(["on", "once-at-end", "lite"])).check(kebabKeyed("kebab-case gate names"));
const Close = Schema.Record(Schema.String, Schema.Literals(["on", "file-only"])).check(kebabKeyed("kebab-case close stage names"));
const Requirements = Schema.Array(GateRequirement);
const Signoff = Schema.Struct({
  "one-way": Schema.optionalKey(Schema.Literal("human")),
  "two-way": Schema.optionalKey(Schema.Literal("human")),
  unlock: Schema.optionalKey(Schema.Literal("off")),
  raise: Schema.optionalKey(UnlockRaise),
});
const UserImpact = Schema.Struct({
  U0: Schema.optionalKey(Requirements),
  U1: Schema.optionalKey(Requirements),
  U2: Schema.optionalKey(Requirements),
  U3: Schema.optionalKey(Requirements),
});
const LiftClass = Schema.String.check(Schema.isPattern(GATE_LIFT_CLASS, { expected: "a lift class: U0, U1 or U<0|1>:<crossing>" }));

/** The floor, by dial. An absent field mandates nothing for its dial. */
export const GatesMandatedFloor = Schema.Struct({
  gates: Schema.optionalKey(Gates),
  required_gates: Schema.optionalKey(Schema.Array(GateName)),
  signoff: Schema.optionalKey(Signoff),
  review: Schema.optionalKey(ReviewPolicy),
  user_impact: Schema.optionalKey(UserImpact),
  close: Schema.optionalKey(Close),
  ceilings: Schema.optionalKey(GateCeilings),
  escalate_on: Schema.optionalKey(Schema.Array(GateEscalation)),
  forbid_lifts: Schema.optionalKey(Schema.Array(LiftClass)),
});
export type GatesMandatedFloor = typeof GatesMandatedFloor.Type;
