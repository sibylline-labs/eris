/**
 * acp.ts — `eris acp <tpm|loop|review>`: an ACP agent on stdio that runs its sessions on OpenCode or
 * Claude Code (runtime.ts, proxy.ts, docs/WORKBENCH.md).
 *
 * The runtime is chosen once, when the agent starts: `--runtime`, else the doctrine's routing for the
 * role (`routing.roles.<role>.runtime`, then `routing.runtime`) for the directory the worker started it
 * in, else the first installed.
 *
 * stdout carries ACP frames only. The verb ends 0 when its host closes stdin; 3 with a failure block
 * when there is no runtime, the named doctrine does not read, or the runtime ends first. Signed out it
 * says so in one INFO line and runs all the same.
 */
import { type VerbHandler } from "../../src/cli/gateway";
import { type AcpDefaults } from "./index";
/** `eris acp`, reading the org's pulled tree through `defaults`. */
export declare const acpHandler: (defaults: AcpDefaults) => VerbHandler;
