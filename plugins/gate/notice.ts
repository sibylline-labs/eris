/**
 * notice.ts — the asks a gate verb raises on its own: the announcement of an unlocked one-way action
 * and the hand-off of a remediation that reached `max_rounds`.
 *
 * The asks client is the build's (`GateDefaults.raiseAsk`): a plugin cannot import another one. A
 * build without it raises nothing, and so does a posture with `ask.mode: paused`.
 *
 * Each notice names the `once` prefixes of its question. An ask of the issue carrying one, as blocking
 * and as one-way as the notice, in any state, means the operator already has it; the service folds
 * concurrent creates of one question into one open ask.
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

/** Raises `notice` unless an ask already carries one of `once`; the failure is the caller's to report. */
export async function raiseOnce(sink: NoticeSink, notice: OperatorNotice, once: ReadonlyArray<string>): Promise<ContractFailure | null> {
  if (sink.raise === undefined || sink.paused) return null;
  const listed = await listAsks(sink.ep, { issue: notice.issue, limit: ASKS_LIST_MAX });
  if (!listed.ok) return listed.failure;
  const stands = listed.value.some(
    (a) => a.binds.issue === notice.issue && a.blocking === notice.blocking && a.door === notice.door && once.some((p) => a.question.startsWith(p)),
  );
  if (stands) return null;
  const raised: Outcome<unknown> = await sink.raise(sink.ep, {
    ...notice,
    question: notice.question.length <= QUESTION_MAX ? notice.question : `${notice.question.slice(0, QUESTION_MAX - CUT.length)}${CUT}`,
    links: notice.links.slice(0, LINKS_MAX),
  });
  return raised.ok ? null : raised.failure;
}
