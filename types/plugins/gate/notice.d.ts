/**
 * notice.ts — the asks a gate verb raises on its own: the announcement of an unlocked one-way action
 * and the hand-off of a remediation that reached `max_rounds`.
 *
 * The asks client is the build's (`GateDefaults.raiseAsk`): a plugin cannot import another one. A
 * build without it raises nothing, and so does a posture with `ask.mode: paused`.
 *
 * Each notice says which questions stand for it. An ask of the issue carrying one, as blocking and as
 * one-way as the notice, in any state, means the operator already has it; the service folds
 * concurrent creates of one question into one open ask.
 *
 * Accepted limit: the match is on the question's text. A listed ask has no trusted field saying eris
 * raised it, so anyone who can create an ask on the issue can write one that suppresses the notice.
 * The receipts, not the notice, are the record of an unlock.
 */
import { type ContractFailure, type GatesEndpoint } from "../../packages/gates-contract/src/index";
import type { GateDefaults, OperatorNotice } from "./index";
export declare const QUESTION_MAX = 4000;
export interface NoticeSink {
    readonly ep: GatesEndpoint;
    readonly raise: GateDefaults["raiseAsk"];
    readonly paused: boolean;
}
/**
 * Raises `notice` unless an ask whose question `stands` for it is listed, or `proceed`, read between
 * the listing and the create, says no. The failure is the caller's to report.
 */
export declare function raiseOnce(sink: NoticeSink, notice: OperatorNotice, stands: (question: string) => boolean | Promise<boolean>, proceed?: () => Promise<boolean>): Promise<ContractFailure | null>;
