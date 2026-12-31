/**
 * explains.ts — the explanation and meaning constants of the doctrine `policy:` contract, and the
 * floor constants they describe: the text `eris doctrine schema`, `gates --explain` and
 * `effect` print. Every string here is user-visible output.
 */
import { type KeyExplain } from "./explain";
export declare const GATE_U_CLASSES: readonly ["U0", "U1", "U2", "U3"];
export type GateUClass = (typeof GATE_U_CLASSES)[number];
/** What a user-impact class must prove before it closes. */
export declare const GATE_REQUIREMENTS: readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"];
export type GateRequirementLiteral = (typeof GATE_REQUIREMENTS)[number];
/** The floor, per class: U1 revert-path; U2 + zero-downtime, e2e; U3 + rollback-rehearsal. */
export declare const GATE_USER_IMPACT_FLOOR: Readonly<Record<GateUClass, readonly GateRequirementLiteral[]>>;
/** The classes whose floor no posture may lower: no downtime, no customer losses. */
export declare const GATE_GUARDED_CLASSES: readonly ["U2", "U3"];
/** Gates that enforce the floor: a posture may run them `lite` or `once-at-end`, never `off`. */
export declare const GATE_FLOOR_GATES: readonly ["final-gates", "user-impact"];
/** The most rounds a posture may allow before the human hand-off: the loop stays bounded. */
export declare const GATE_MAX_ROUNDS_CAP = 5;
export declare const gateModeMeanings: import("effect/Schema").Annotations.Annotations;
export declare const closeModeMeanings: import("effect/Schema").Annotations.Annotations;
export declare const signoffMeanings: import("effect/Schema").Annotations.Annotations;
export declare const rungMeanings: import("effect/Schema").Annotations.Annotations;
export declare const escalationMeanings: import("effect/Schema").Annotations.Annotations;
export declare const requirementMeanings: import("effect/Schema").Annotations.Annotations;
export declare const liftRungMeanings: import("effect/Schema").Annotations.Annotations;
export declare const liftsExplained: import("effect/Schema").Annotations.Annotations;
/** The work gates a posture can tune, by name: what each one does and what turning it up or down costs. */
export declare const GATE_EXPLAINS: Readonly<Record<string, KeyExplain>>;
/** The close stages a posture can tune, by name: the steps that run after an issue lands. */
export declare const GATE_CLOSE_EXPLAINS: Readonly<Record<string, KeyExplain>>;
export declare const gatesExplained: import("effect/Schema").Annotations.Annotations;
export declare const raisedModeMeanings: import("effect/Schema").Annotations.Annotations;
/** One profile's raised gates, and the block of them: the same dials as `gates`, held to a profile. */
export declare const profileGateModesExplained: import("effect/Schema").Annotations.Annotations;
export declare const profileGatesExplained: import("effect/Schema").Annotations.Annotations;
export declare const remediateTriggerMeanings: import("effect/Schema").Annotations.Annotations;
export declare const remediateScopeMeanings: import("effect/Schema").Annotations.Annotations;
export declare const remediateOnExplained: import("effect/Schema").Annotations.Annotations;
export declare const maxRoundsExplained: import("effect/Schema").Annotations.Annotations;
export declare const remediateLoopExplained: import("effect/Schema").Annotations.Annotations;
export declare const runtimeDefaultExplained: import("effect/Schema").Annotations.Annotations;
export declare const runtimeEscalateExplained: import("effect/Schema").Annotations.Annotations;
export declare const remediateRuntimeExplained: import("effect/Schema").Annotations.Annotations;
export declare const remediateScopeExplained: import("effect/Schema").Annotations.Annotations;
export declare const remediateExplained: import("effect/Schema").Annotations.Annotations;
export declare const profileDefaultExplained: import("effect/Schema").Annotations.Annotations;
export declare const escalateOnExplained: import("effect/Schema").Annotations.Annotations;
export declare const oneWayExplained: import("effect/Schema").Annotations.Annotations;
export declare const twoWayExplained: import("effect/Schema").Annotations.Annotations;
export declare const signoffExplained: import("effect/Schema").Annotations.Annotations;
export declare const closeExplained: import("effect/Schema").Annotations.Annotations;
export declare const ceilingsExplained: import("effect/Schema").Annotations.Annotations;
export declare const ladderClassesExplained: import("effect/Schema").Annotations.Annotations;
export declare const u0Explained: import("effect/Schema").Annotations.Annotations;
export declare const u1Explained: import("effect/Schema").Annotations.Annotations;
export declare const u2Explained: import("effect/Schema").Annotations.Annotations;
export declare const u3Explained: import("effect/Schema").Annotations.Annotations;
export declare const userImpactExplained: import("effect/Schema").Annotations.Annotations;
export declare const policyDescribed: import("effect/Schema").Annotations.Annotations;
