/**
 * notice.ts — an ask eris raises itself, not at an agent's request: the build hands it to the gate
 * verbs. It sends no `session`, so a system notice never spends a session's ask budget.
 */
import type { GateActor, Outcome } from "../../packages/gates-contract/src/index";
export interface AskNotice {
    readonly issue: string;
    readonly question: string;
    readonly blocking: boolean;
    readonly door: "one-way" | "two-way";
    /** None: a free-text ask. */
    readonly options: ReadonlyArray<{
        readonly id: string;
        readonly label: string;
    }>;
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
export declare function raiseNotice(ep: NoticeEndpoint, n: AskNotice): Promise<Outcome<{
    readonly id: string;
}>>;
