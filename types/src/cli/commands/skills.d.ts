/**
 * skills.ts — `eris skills <command>`: the agent skills this build publishes
 * (docs/SKILLS.md), and the kind-contract lint over any skill tree. `install` is
 * ./skills/install.ts, `lint` ./skills/lint.ts.
 */
import type { VerbContext } from "../../main";
export declare function runSkills(args: string[], ctx: VerbContext): Promise<number>;
