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

import { ASKS_LIST_MAX, type ContractFailure, type GatesEndpoint, listAsks, type Outcome } from "eris/gates-contract";
import type { GateDefaults, OperatorNotice } from "./index";

export const QUESTION_MAX = 4000;
const LINKS_MAX = 20;
const CUT = "\n[cut here: the receipt lists the rest]";

export interface NoticeSink {
  readonly ep: GatesEndpoint;
  readonly raise: GateDefaults["raiseAsk"];
  readonly paused: boolean;
}

/**
 * Raises `notice` unless an ask whose question `stands` for it is listed, or `proceed`, read between
 * the listing and the create, says no. The failure is the caller's to report.
 */
export async function raiseOnce(
  sink: NoticeSink,
  notice: OperatorNotice,
  stands: (question: string) => boolean | Promise<boolean>,
  proceed: () => Promise<boolean> = async () => true,
): Promise<ContractFailure | null> {
  if (sink.raise === undefined || sink.paused) return null;
  const listed = await listAsks(sink.ep, { issue: notice.issue, limit: ASKS_LIST_MAX });
  if (!listed.ok) return listed.failure;
  for (const a of listed.value) {
    if (a.binds.issue === notice.issue && a.blocking === notice.blocking && a.door === notice.door && (await stands(a.question))) return null;
  }
  if (!(await proceed())) return null;
  const raised: Outcome<unknown> = await sink.raise(sink.ep, {
    ...notice,
    question: notice.question.length <= QUESTION_MAX ? notice.question : `${notice.question.slice(0, QUESTION_MAX - CUT.length)}${CUT}`,
    links: notice.links.slice(0, LINKS_MAX),
  });
  return raised.ok ? null : raised.failure;
}
