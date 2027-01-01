/**
 * notice.ts — an ask eris raises itself, not at an agent's request: the build hands it to the gate
 * verbs. It sends no `session`, so a system notice never spends a session's ask budget.
 */

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { GateActor, Outcome } from "eris/gates-contract";
import { fail, succeed } from "eris/gates-contract";
import { askerChain, contextLinks } from "./ask";
import { AskCreate, asksContractMismatch, loginBearer, toErisError, type AsksError } from "./contract";
import { gatewayAsks } from "./gateway";
import { AsksAdapter } from "./service";

export interface AskNotice {
  readonly issue: string;
  readonly question: string;
  readonly blocking: boolean;
  readonly door: "one-way" | "two-way";
  /** None: a free-text ask. */
  readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly links: ReadonlyArray<string>;
  readonly headSha?: string | undefined;
  readonly actor: string;
  readonly actorInfo?: GateActor | undefined;
}

/** The asks API's host and `eris login` token, as the caller already resolved them. */
export interface NoticeEndpoint {
  readonly base: string;
  readonly token: string;
  readonly fetch: typeof globalThis.fetch;
}

export async function raiseNotice(ep: NoticeEndpoint, n: AskNotice): Promise<Outcome<{ readonly id: string }>> {
  const who = { actor: n.actor, ...(n.actorInfo !== undefined ? { actorInfo: n.actorInfo } : {}) };
  const send: Effect.Effect<{ readonly id: string }, AsksError, AsksAdapter> = Effect.gen(function* () {
    const body = yield* Schema.decodeUnknownEffect(AskCreate)({
      question: n.question,
      options: n.options,
      free_text: n.options.length === 0,
      blocking: n.blocking,
      door: n.door,
      binds: { issue: n.issue, ...(n.headSha !== undefined ? { head_sha: n.headSha } : {}) },
      asker: askerChain(who),
      context_links: [...contextLinks(who), ...n.links].slice(0, 20),
    }).pipe(Effect.mapError(() => asksContractMismatch(`the notice for ${n.issue} is not an ask@1 create`)));
    const asks = yield* AsksAdapter.current;
    return yield* asks.create(body);
  });
  const sent = await Effect.runPromise(
    Effect.result(send.pipe(Effect.provide(gatewayAsks({ baseUrl: ep.base, auth: loginBearer(ep.token), fetch: ep.fetch })))),
  );
  if (Result.isSuccess(sent)) return succeed({ id: sent.success.id });
  const e = toErisError(sent.failure);
  return fail({ slug: e.slug, what: e.what, fix: e.fix ?? "", docs: e.docs ?? `docs/ERRORS.md#${e.slug}`, exit: 3 });
}
