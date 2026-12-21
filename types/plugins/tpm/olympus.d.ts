/**
 * olympus.ts — the optional signed-in read adapter: initiatives, projects and their issues from the
 * gateway's `/v1/linear` reads, and enrolment and review Epics from `/v1/socrates`, mapped onto the
 * audit snapshot. Every call is a GET on the `eris login` bearer.
 *
 * Invariants:
 *  - reads only: this module sends GET and nothing else;
 *  - every reply is decoded through a Schema before it is used; a reply that does not decode is a
 *    failed leg (`bad-reply`), never an empty one;
 *  - every walk is bounded (`PAGE_CEILINGS`): past a ceiling the leg fails as `truncated`, so part of
 *    an initiative is never audited as the whole of it;
 *  - issue rows are read only for projects that are not completed or canceled;
 *  - an initiative whose nested projects or sub-initiatives overflow one read is resolved from the
 *    paginated initiative and project lists instead, under the same ceilings.
 */
import { type TpmInitiative, type TpmIssue, type TpmProject, type TpmSocrates } from "./contract";
/**
 * The page ceilings one audit may spend: at most 20 initiative reads, 10 project pages, per project 80 pages of open
 * issues, 40 of recently completed ones and 40 reads of an open parent's children.
 */
export declare const PAGE_CEILINGS: {
    readonly initiatives: 20;
    readonly projectPages: 10;
    readonly issuePagesPerProject: 80;
    readonly completedPagesPerProject: 40;
    readonly parentReads: 40;
};
export interface Gateway {
    readonly url: string;
    readonly token: string;
    readonly fetch?: typeof globalThis.fetch | undefined;
}
export type LegFailure = {
    readonly kind: "unauthorized" | "unreachable" | "bad-reply" | "not-found" | "truncated" | "invalid-url";
    readonly what: string;
};
export type Leg<A> = {
    readonly ok: true;
    readonly value: A;
} | {
    readonly ok: false;
    readonly failure: LegFailure;
};
/**
 * The initiative `ref` (UUID, short key `I-28`, slug or Linear initiative URL) and every sub-initiative under it, breadth first, at most `PAGE_CEILINGS.initiatives` reads.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/linear
 *   gated_by: srn:contract:olympus/object/token
 */
export declare function readInitiatives(gw: Gateway, ref: string): Promise<Leg<TpmInitiative[]>>;
/** How far back completed issues are read: `captureDays` before `nowMs`. */
export interface IssueWindow {
    readonly captureDays: number;
    readonly nowMs: number;
}
export interface LinearRead {
    readonly initiatives: TpmInitiative[];
    readonly projects: TpmProject[];
    readonly issues: TpmIssue[];
}
/** Which projects `ref` names: by id, by Linear URL or slug (with or without its trailing id), or by exact name. */
export declare function projectMatcher(ref: string): ((p: {
    readonly id: string;
    readonly name: string;
    readonly url: string;
}) => boolean) | LegFailure;
export declare function readLinearProject(gw: Gateway, ref: string, window: IssueWindow): Promise<Leg<LinearRead>>;
export declare function readLinearInitiative(gw: Gateway, ref: string, window: IssueWindow): Promise<Leg<LinearRead>>;
/**
 * Read the Socrates settings and status.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/socrates
 *   gated_by: srn:contract:olympus/object/token
 */
export declare function readSocrates(gw: Gateway): Promise<Leg<TpmSocrates>>;
