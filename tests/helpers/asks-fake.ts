/** An in-memory `/v1/asks`: create (201) and list, as much of the route as a raised notice reaches. */

import type { AskCreate } from "../../plugins/ask/contract";

export type FakeAsk = AskCreate & { readonly id: string; readonly state: string };

export function fakeAsks() {
  const rows: FakeAsk[] = [];
  const state = {
    rows,
    /** When set, every create answers this status. */
    refuse: 0,
    answer(method: string, body: string): { status: number; body: unknown } {
      if (method === "GET") return { status: 200, body: { asks: rows, next: null } };
      if (state.refuse !== 0) return { status: state.refuse, body: { status: state.refuse, code: "unavailable" } };
      const made = { ...(JSON.parse(body) as AskCreate), id: `ask_${rows.length + 1}`, state: "open" };
      rows.push(made);
      return { status: 201, body: { ...made, schema: "ask@1", recommend: null, answer: null, created_at: "2026-11-18T12:00:00.000Z" } };
    },
  };
  return state;
}
