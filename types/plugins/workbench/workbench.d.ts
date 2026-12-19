/**
 * workbench.ts — `eris workbench <command>`: register the Eris agents with the Linear coding worker
 * (worker.ts), and say whether they will work (docs/WORKBENCH.md).
 *
 * Each agent is a custom ACP target whose command is this eris, `acp <role>`: the absolute path of
 * the program running now, so a worker started with a short PATH still finds it.
 *
 * Exit status: 0 on success; 1 when `doctor` finds a failing check (the report is on stdout, as
 * `eris skills lint` prints its findings); 2 on bad arguments; 3 with a failure block otherwise.
 */
import { type AcpRole } from "../../packages/gates-contract/src/index";
import { type Runner, type VerbHandler } from "../../src/cli/gateway";
import { type WorkbenchDefaults } from "./index";
import { type AcpTarget } from "./worker";
export interface WorkbenchDeps {
    readonly runner?: Runner;
    /** The answer to the one confirmation; a terminal prompt on stderr when absent. */
    readonly confirm?: (question: string) => Promise<boolean>;
    readonly cwd?: string;
}
/** The command a target runs: this eris, `acp <role>`. */
export declare function targetFor(role: AcpRole, stored: Readonly<Record<string, unknown>> | undefined): AcpTarget;
/** `eris workbench`, checking the agents through `defaults`. */
export declare const workbenchHandler: (defaults: WorkbenchDefaults, deps?: WorkbenchDeps) => VerbHandler;
