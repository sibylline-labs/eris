/**
 * ladder.ts — the door-class ladder file reader (`readLadder`), built over the pure ladder contract
 * in `eris/gates-contract`.
 */
import { BLEED_REDUCING, DEFAULT_RUNG, DEFAULT_RUNGS, DOOR_SIGNOFF, DoorLadder, type DoorRung, type DoorRungInput, doorRung, doorRungs, RUNG_MEANS } from "../../packages/gates-contract/src/index";
export { BLEED_REDUCING, DEFAULT_RUNG, DEFAULT_RUNGS, DOOR_SIGNOFF, DoorLadder, type DoorRung, type DoorRungInput, doorRung, doorRungs, RUNG_MEANS };
/** The ladder at `file`, or null when there is none (every class at its default rung, `DEFAULT_RUNGS`). */
export declare function readLadder(file: string): DoorLadder | null;
