/**
 * start.ts — the tracker move a Workbench `eris-loop` session makes when it starts an issue, the one
 * `eris loop launch` makes for a launched session.
 *
 * Invariants:
 *  - an issue moves to In Progress only while its state is unstarted; a started or closed issue stands;
 *  - it only warns, once, on failure: the session is already running and its turn goes on;
 *  - it runs only when a login resolved, so a standalone session changes nothing on the tracker.
 */
import { type GatesEndpoint } from "../../packages/gates-contract/src/index";
export declare function moveToStarted(ep: GatesEndpoint, issue: string, warn: (line: string) => void): Promise<void>;
