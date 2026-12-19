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
/** The page ceilings one audit may spend: at most 20 initiative reads, 10 project pages, 40 issue pages per project. */
export declare const PAGE_CEILINGS: {
    readonly initiatives: 20;
    readonly projectPages: 10;
    readonly issuePagesPerProject: 40;
};
export interface Gateway {
    readonly url: string;
    readonly token: string;
    readonly fetch?: typeof globalThis.fetch | undefined;
}
export type LegFailure = {
    readonly kind: "unauthorized" | "unreachable" | "bad-reply" | "not-found" | "truncated";
    readonly what: string;
};
export type Leg<A> = {
    readonly ok: true;
    readonly value: A;
} | {
    readonly ok: false;
    readonly failure: LegFailure;
};
/** The initiative `ref` and every sub-initiative under it, breadth first, at most `PAGE_CEILINGS.initiatives` reads. */
export declare function readInitiatives(gw: Gateway, ref: string): Promise<Leg<TpmInitiative[]>>;
export interface LinearRead {
    readonly initiatives: TpmInitiative[];
    readonly projects: TpmProject[];
    readonly issues: TpmIssue[];
}
export declare function readLinearProject(gw: Gateway, ref: string): Promise<Leg<LinearRead>>;
export declare function readLinearInitiative(gw: Gateway, ref: string): Promise<Leg<LinearRead>>;
export declare function readSocrates(gw: Gateway): Promise<Leg<TpmSocrates>>;
