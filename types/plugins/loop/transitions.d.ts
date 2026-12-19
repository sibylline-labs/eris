/**
 * transitions.ts — what a loop verb writes to the tracker besides its claim: a launch moves the issue,
 * and its parent, to In Progress while each is unstarted; a stop moves an issue back to Todo only while
 * it is In Progress (state type `started` named "In Progress"); In Review, Blocked and every other state
 * stand. A closed issue is never reopened. Each move only warns on failure: the session already
 * started (or stopped), and that outcome stands.
 */
import { type GatesEndpoint, type LinearStateTarget } from "../../packages/gates-contract/src/index";
import type { Warn } from "./claims";
/** State types of an issue not started yet. */
export declare const UNSTARTED_STATE_TYPES: ReadonlySet<string>;
/** State types of a closed issue. */
export declare const CLOSED_STATE_TYPES: ReadonlySet<string>;
export declare const STARTED: LinearStateTarget;
export declare const TODO: LinearStateTarget;
/** Move `issue` and its parent to In Progress while each is unstarted; started and closed states stand. */
export declare function startIssue(ep: GatesEndpoint, issue: string, warn: Warn): Promise<void>;
/** Move `issue` back to Todo after its session stopped, only while it is In Progress. */
export declare function stopIssue(ep: GatesEndpoint, issue: string, warn: Warn): Promise<void>;
/**
 * Whether `issue` is closed. A gate ahead of a resume, so it fails closed: an auth, transport, rate
 * limit or contract failure stops the verb rather than reading as "open". An issue the gateway does
 * not know warns and counts as closed: there is nothing there to continue.
 */
export declare function isClosed(ep: GatesEndpoint, issue: string, warn: Warn): Promise<boolean>;
