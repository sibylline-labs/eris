/**
 * floor.ts — the user-impact class `eris gate check` holds an issue to. The requirement lists are
 * `USER_IMPACT_FLOOR` in eris/gates-contract, raised by the active posture through `requirementsFor`;
 * nothing here restates them.
 *
 * The agent proposes the class on its receipts (`--impact`). Folded oldest first, a higher class
 * always raises; a lower one lowers only from U0/U1, or on a receipt that carries a human grant
 * (`isHumanGrant(authorized)`). The tracker's authorship cannot tell a human from an agent, so the
 * grant is the only signal.
 */
import { type GateReceipt, type UClass } from "../../packages/gates-contract/src/index";
export interface IgnoredLowering {
    readonly gate: string;
    readonly from: UClass;
    readonly to: UClass;
}
/** The issue's effective class from its receipts, oldest first, and the lowerings refused for want of a human grant. */
export declare function effectiveClass(receipts: ReadonlyArray<GateReceipt>): {
    cls: UClass | undefined;
    ignored: IgnoredLowering[];
};
