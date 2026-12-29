/**
 * The Socrates contract v1 beyond submit: classify, policy, evidence, consult,
 * resolve and status. Each route's request (where it takes one) and its response,
 * which decodes as the body or the gateway's problem+json error, nothing else.
 *
 * A vendored copy, like socrates-contract.v1.ts, decoding the same golden file
 * (tests/fixtures/socrates-contract-v1.json, `messages.<route>`).
 *
 * Invariants:
 *  - Every response is a two-member union: body | `SocratesProblem`.
 *  - A failed gate says why. An override link names a hard gate that failed, at
 *    most once, and a `pass` offers none. An override reason is one line.
 *  - Rubric answers map a `snake_case` gate key to the answer as the rubric
 *    spells it (kebab-case): the questions belong to the rubric version, not to
 *    this file.
 *  - IDs are opaque bounded strings. The policy hash names a policy, never an entry.
 */
import * as Schema from "effect/Schema";
export { SocratesDocKind, SocratesOverride } from "./socrates-contract.v1";
/** Every route, so a verb never spells a path or method by hand. */
export declare const SOCRATES_ROUTES: {
    readonly submit: {
        readonly method: "POST";
        readonly path: "/v1/socrates/submit";
    };
    readonly classify: {
        readonly method: "POST";
        readonly path: "/v1/socrates/classify";
    };
    readonly policy: {
        readonly method: "GET";
        readonly path: "/v1/socrates/policy";
    };
    readonly evidence_create: {
        readonly method: "POST";
        readonly path: "/v1/socrates/evidence";
    };
    readonly evidence_get: {
        readonly method: "GET";
        readonly path: "/v1/socrates/evidence/{fragment_id}";
    };
    readonly consult: {
        readonly method: "GET";
        readonly path: "/v1/socrates/consult";
    };
    readonly resolve: {
        readonly method: "POST";
        readonly path: "/v1/socrates/resolve";
    };
    readonly status: {
        readonly method: "GET";
        readonly path: "/v1/socrates/status";
    };
    readonly settings_team: {
        readonly method: "PUT";
        readonly path: "/v1/socrates/settings/team";
    };
    readonly settings: {
        readonly method: "GET";
        readonly path: "/v1/socrates/settings";
    };
    readonly settings_policy: {
        readonly method: "PUT";
        readonly path: "/v1/socrates/settings/policy";
    };
    readonly settings_canon: {
        readonly method: "PUT";
        readonly path: "/v1/socrates/settings/canon";
    };
    readonly settings_enrolment: {
        readonly method: "PUT";
        readonly path: "/v1/socrates/settings/enrolment";
    };
    readonly settings_projects: {
        readonly method: "GET";
        readonly path: "/v1/socrates/settings/projects";
    };
    readonly dream: {
        readonly method: "POST";
        readonly path: "/v1/socrates/dream";
    };
    readonly dream_get: {
        readonly method: "GET";
        readonly path: "/v1/socrates/dream/{run_id}";
    };
};
export declare const SOCRATES_GATE_REASON_MAX_LENGTH = 500;
export declare const SOCRATES_DOC_TITLE_MAX_LENGTH = 500;
export declare const SOCRATES_DOC_MAX_LENGTH = 1000000;
export declare const SOCRATES_ID_MAX_LENGTH = 200;
export declare const SOCRATES_PROJECT_MAX_LENGTH = 255;
export declare const SocratesGateKind: Schema.Literals<readonly ["hard", "soft"]>;
export declare const SocratesGateOutcome: Schema.Literals<readonly ["pass", "fail", "off", "overridden"]>;
export declare const SocratesVerbosity: Schema.Literals<readonly ["spine", "load_bearing", "considered", "chatty", "everything"]>;
export declare const SocratesEscalation: Schema.Literals<readonly ["off", "evidence", "connected_repos"]>;
export declare const SocratesReporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
export declare const SocratesResolveOutcome: Schema.Literals<readonly ["resolved", "queued"]>;
export declare const IsoDatetime: Schema.String;
export declare const ProjectHint: Schema.String;
export declare const SocratesClassifyRequest: Schema.Struct<{
    readonly schema_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly rubric_version: Schema.String;
    readonly candidate: Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["decision", "practice", "prd", "conflict"]>;
        readonly title: Schema.String;
        readonly statement: Schema.String;
        readonly source: Schema.String;
        readonly project: Schema.optional<Schema.String>;
        readonly scope: Schema.optional<Schema.String>;
        readonly section: Schema.optional<Schema.String>;
        readonly evidence: Schema.optional<Schema.String>;
        readonly target: Schema.optional<Schema.Literals<readonly ["one_pager", "lbd", "ka", "retro", "canon", "practices"]>>;
    }>;
    readonly answers: Schema.$Record<Schema.String, Schema.String>;
    readonly overrides: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly gate: Schema.String;
        readonly reason: Schema.String;
    }>>>;
    readonly repo_policy: Schema.optional<Schema.Struct<{
        readonly gates: Schema.optional<Schema.$Record<Schema.String, Schema.Struct<{
            readonly enabled: Schema.Literal<true>;
        }>>>;
        readonly threshold: Schema.optional<Schema.Finite>;
        readonly auto_resolve: Schema.optional<Schema.Literal<false>>;
    }>>;
}>;
export type SocratesClassifyRequest = typeof SocratesClassifyRequest.Type;
export declare const SocratesGateResult: Schema.Struct<{
    readonly gate: Schema.String;
    readonly kind: Schema.Literals<readonly ["hard", "soft"]>;
    readonly outcome: Schema.Literals<readonly ["pass", "fail", "off", "overridden"]>;
    readonly reason: Schema.optional<Schema.String>;
}>;
export declare const SocratesOverrideLink: Schema.Struct<{
    readonly href: Schema.String;
    readonly method: Schema.Literal<"POST">;
    readonly gate: Schema.String;
    readonly title: Schema.optional<Schema.String>;
}>;
export declare const SocratesClassifyResult: Schema.Struct<{
    readonly verdict: Schema.Literals<readonly ["pass", "fail", "escalate"]>;
    readonly rubric_version: Schema.String;
    readonly policy_hash: Schema.String;
    readonly score: Schema.Finite;
    readonly threshold: Schema.Finite;
    readonly gates: Schema.$Array<Schema.Struct<{
        readonly gate: Schema.String;
        readonly kind: Schema.Literals<readonly ["hard", "soft"]>;
        readonly outcome: Schema.Literals<readonly ["pass", "fail", "off", "overridden"]>;
        readonly reason: Schema.optional<Schema.String>;
    }>>;
    readonly meta: Schema.Struct<{
        readonly _links: Schema.Struct<{
            readonly override: Schema.optional<Schema.$Array<Schema.Struct<{
                readonly href: Schema.String;
                readonly method: Schema.Literal<"POST">;
                readonly gate: Schema.String;
                readonly title: Schema.optional<Schema.String>;
            }>>>;
        }>;
    }>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesClassifyResult = typeof SocratesClassifyResult.Type;
export declare const SocratesClassifyResponse: Schema.Union<readonly [Schema.Struct<{
    readonly verdict: Schema.Literals<readonly ["pass", "fail", "escalate"]>;
    readonly rubric_version: Schema.String;
    readonly policy_hash: Schema.String;
    readonly score: Schema.Finite;
    readonly threshold: Schema.Finite;
    readonly gates: Schema.$Array<Schema.Struct<{
        readonly gate: Schema.String;
        readonly kind: Schema.Literals<readonly ["hard", "soft"]>;
        readonly outcome: Schema.Literals<readonly ["pass", "fail", "off", "overridden"]>;
        readonly reason: Schema.optional<Schema.String>;
    }>>;
    readonly meta: Schema.Struct<{
        readonly _links: Schema.Struct<{
            readonly override: Schema.optional<Schema.$Array<Schema.Struct<{
                readonly href: Schema.String;
                readonly method: Schema.Literal<"POST">;
                readonly gate: Schema.String;
                readonly title: Schema.optional<Schema.String>;
            }>>>;
        }>;
    }>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
export declare const SocratesPolicy: Schema.Struct<{
    readonly gates: Schema.$Record<Schema.String, Schema.Struct<{
        readonly enabled: Schema.Boolean;
        readonly weight: Schema.Finite;
    }>>;
    readonly threshold: Schema.Finite;
    readonly verbosity: Schema.Literals<readonly ["spine", "load_bearing", "considered", "chatty", "everything"]>;
    readonly escalation: Schema.Literals<readonly ["off", "evidence", "connected_repos"]>;
    readonly auto_resolve: Schema.Boolean;
    readonly reporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
}>;
export declare const SocratesPolicyResult: Schema.Struct<{
    readonly rubric_version: Schema.String;
    readonly policy_hash: Schema.String;
    readonly policy: Schema.Struct<{
        readonly gates: Schema.$Record<Schema.String, Schema.Struct<{
            readonly enabled: Schema.Boolean;
            readonly weight: Schema.Finite;
        }>>;
        readonly threshold: Schema.Finite;
        readonly verbosity: Schema.Literals<readonly ["spine", "load_bearing", "considered", "chatty", "everything"]>;
        readonly escalation: Schema.Literals<readonly ["off", "evidence", "connected_repos"]>;
        readonly auto_resolve: Schema.Boolean;
        readonly reporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
    }>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesPolicyResult = typeof SocratesPolicyResult.Type;
export declare const SocratesPolicyResponse: Schema.Union<readonly [Schema.Struct<{
    readonly rubric_version: Schema.String;
    readonly policy_hash: Schema.String;
    readonly policy: Schema.Struct<{
        readonly gates: Schema.$Record<Schema.String, Schema.Struct<{
            readonly enabled: Schema.Boolean;
            readonly weight: Schema.Finite;
        }>>;
        readonly threshold: Schema.Finite;
        readonly verbosity: Schema.Literals<readonly ["spine", "load_bearing", "considered", "chatty", "everything"]>;
        readonly escalation: Schema.Literals<readonly ["off", "evidence", "connected_repos"]>;
        readonly auto_resolve: Schema.Boolean;
        readonly reporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
    }>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
export declare const SocratesEvidenceCreateRequest: Schema.Struct<{
    readonly schema_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly candidate_id: Schema.optional<Schema.String>;
    readonly kind: Schema.Literals<readonly ["code", "doc", "session_utterance"]>;
    readonly provenance: Schema.String;
    readonly content: Schema.String;
}>;
export type SocratesEvidenceCreateRequest = typeof SocratesEvidenceCreateRequest.Type;
export declare const SocratesEvidenceReceipt: Schema.Struct<{
    readonly fragment_id: Schema.String;
    readonly candidate_id: Schema.optional<Schema.String>;
    readonly expires_at: Schema.String;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export declare const SocratesEvidenceCreateResponse: Schema.Union<readonly [Schema.Struct<{
    readonly fragment_id: Schema.String;
    readonly candidate_id: Schema.optional<Schema.String>;
    readonly expires_at: Schema.String;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
export declare const SocratesEvidenceGetRequest: Schema.Struct<{
    readonly fragment_id: Schema.String;
}>;
export declare const SocratesEvidenceFragment: Schema.Struct<{
    readonly fragment_id: Schema.String;
    readonly candidate_id: Schema.optional<Schema.String>;
    readonly kind: Schema.Literals<readonly ["code", "doc", "session_utterance"]>;
    readonly provenance: Schema.String;
    readonly content: Schema.String;
    readonly created_at: Schema.String;
    readonly expires_at: Schema.String;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export declare const SocratesEvidenceGetResponse: Schema.Union<readonly [Schema.Struct<{
    readonly fragment_id: Schema.String;
    readonly candidate_id: Schema.optional<Schema.String>;
    readonly kind: Schema.Literals<readonly ["code", "doc", "session_utterance"]>;
    readonly provenance: Schema.String;
    readonly content: Schema.String;
    readonly created_at: Schema.String;
    readonly expires_at: Schema.String;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
/** Canon only: `effective` is the project's (or named team's) Canon then the org Canon; `team` or `org` reads one tier. */
export declare const SocratesCanonScope: Schema.Literals<readonly ["effective", "team", "org"]>;
export type SocratesCanonScope = typeof SocratesCanonScope.Type;
export declare const SocratesCanonTier: Schema.Literals<readonly ["team", "org"]>;
export declare const SocratesConsultRequest: Schema.Struct<{
    readonly doc: Schema.Literals<readonly ["one_pager", "lbd", "ka", "retro", "canon", "practices"]>;
    readonly project: Schema.optional<Schema.String>;
    readonly scope: Schema.optional<Schema.Literals<readonly ["effective", "team", "org"]>>;
    readonly team: Schema.optional<Schema.String>;
}>;
/** One Canon a tiered consult served, in the order its markdown holds them. */
export declare const SocratesConsultSource: Schema.Struct<{
    readonly tier: Schema.Literals<readonly ["team", "org"]>;
    readonly team_key: Schema.optional<Schema.String>;
    readonly title: Schema.String;
    readonly url: Schema.String;
}>;
export type SocratesConsultSource = typeof SocratesConsultSource.Type;
export declare const SocratesConsultResult: Schema.Struct<{
    readonly doc: Schema.Literals<readonly ["one_pager", "lbd", "ka", "retro", "canon", "practices"]>;
    readonly title: Schema.String;
    readonly url: Schema.String;
    readonly markdown: Schema.String;
    readonly fetched_at: Schema.String;
    readonly sources: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly tier: Schema.Literals<readonly ["team", "org"]>;
        readonly team_key: Schema.optional<Schema.String>;
        readonly title: Schema.String;
        readonly url: Schema.String;
    }>>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesConsultResult = typeof SocratesConsultResult.Type;
export declare const SocratesConsultResponse: Schema.Union<readonly [Schema.Struct<{
    readonly doc: Schema.Literals<readonly ["one_pager", "lbd", "ka", "retro", "canon", "practices"]>;
    readonly title: Schema.String;
    readonly url: Schema.String;
    readonly markdown: Schema.String;
    readonly fetched_at: Schema.String;
    readonly sources: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly tier: Schema.Literals<readonly ["team", "org"]>;
        readonly team_key: Schema.optional<Schema.String>;
        readonly title: Schema.String;
        readonly url: Schema.String;
    }>>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
/** The living docs an amendment may route a Done decision to. */
export declare const SOCRATES_AMEND_TARGETS: readonly ["lbd", "ka", "practices"];
/** At most one amendment per child one resolve reads (one page of an Epic's children). */
export declare const SOCRATES_RESOLVE_AMENDMENTS_MAX = 250;
/** What an amendment may change on a Done child: at least one of its title, statement or target. */
export declare const SocratesAmendmentFields: Schema.Struct<{
    readonly title: Schema.optional<Schema.String>;
    readonly statement: Schema.optional<Schema.String>;
    readonly target: Schema.optional<Schema.Literals<readonly ["lbd", "ka", "practices"]>>;
    readonly source_comment: Schema.optional<Schema.String>;
}>;
/** An edit to one Done child before resolve writes it. It carries no verdict: the child's Linear
 *  state, set by a person, stays the only one. */
export declare const SocratesResolveAmendment: Schema.Struct<{
    readonly child: Schema.String;
    readonly title: Schema.optional<Schema.String>;
    readonly statement: Schema.optional<Schema.String>;
    readonly target: Schema.optional<Schema.Literals<readonly ["lbd", "ka", "practices"]>>;
    readonly source_comment: Schema.optional<Schema.String>;
}>;
export type SocratesResolveAmendment = typeof SocratesResolveAmendment.Type;
export declare const SocratesResolveRequest: Schema.Struct<{
    readonly schema_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly epic: Schema.String;
    readonly amendments: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly child: Schema.String;
        readonly title: Schema.optional<Schema.String>;
        readonly statement: Schema.optional<Schema.String>;
        readonly target: Schema.optional<Schema.Literals<readonly ["lbd", "ka", "practices"]>>;
        readonly source_comment: Schema.optional<Schema.String>;
    }>>>;
}>;
export declare const SocratesResolveReceipt: Schema.Struct<{
    readonly epic: Schema.String;
    readonly outcome: Schema.Literals<readonly ["resolved", "queued"]>;
    readonly applied: Schema.$Array<Schema.String>;
    readonly carried_over: Schema.$Array<Schema.String>;
    readonly carry_over_epic: Schema.optional<Schema.String>;
    /** The applied children whose entry was written as amended. */
    readonly amended: Schema.optional<Schema.$Array<Schema.String>>;
    readonly reporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export declare const SocratesResolveResponse: Schema.Union<readonly [Schema.Struct<{
    readonly epic: Schema.String;
    readonly outcome: Schema.Literals<readonly ["resolved", "queued"]>;
    readonly applied: Schema.$Array<Schema.String>;
    readonly carried_over: Schema.$Array<Schema.String>;
    readonly carry_over_epic: Schema.optional<Schema.String>;
    /** The applied children whose entry was written as amended. */
    readonly amended: Schema.optional<Schema.$Array<Schema.String>>;
    readonly reporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
export declare const SocratesStatusRequest: Schema.Struct<{
    readonly candidate_id: Schema.optional<Schema.String>;
}>;
export declare const SocratesStatusResult: Schema.Struct<{
    readonly rubric_version: Schema.String;
    readonly policy_hash: Schema.String;
    readonly pending_candidates: Schema.Int;
    readonly open_epics: Schema.$Array<Schema.Struct<{
        readonly epic: Schema.String;
        readonly project: Schema.String;
        readonly url: Schema.String;
        readonly open_children: Schema.Int;
    }>>;
    readonly candidate: Schema.optional<Schema.Struct<{
        readonly candidate_id: Schema.String;
        readonly state: Schema.Literals<readonly ["pending", "filed", "needs_input", "resolved", "rejected"]>;
        readonly issue_url: Schema.optional<Schema.String>;
        readonly held_until: Schema.optional<Schema.String>;
        readonly held_reason: Schema.optional<Schema.Literal<"verbosity_cap">>;
        readonly doc_url: Schema.optional<Schema.String>;
        readonly entry_id: Schema.optional<Schema.String>;
    }>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesStatusResult = typeof SocratesStatusResult.Type;
export declare const SocratesStatusResponse: Schema.Union<readonly [Schema.Struct<{
    readonly rubric_version: Schema.String;
    readonly policy_hash: Schema.String;
    readonly pending_candidates: Schema.Int;
    readonly open_epics: Schema.$Array<Schema.Struct<{
        readonly epic: Schema.String;
        readonly project: Schema.String;
        readonly url: Schema.String;
        readonly open_children: Schema.Int;
    }>>;
    readonly candidate: Schema.optional<Schema.Struct<{
        readonly candidate_id: Schema.String;
        readonly state: Schema.Literals<readonly ["pending", "filed", "needs_input", "resolved", "rejected"]>;
        readonly issue_url: Schema.optional<Schema.String>;
        readonly held_until: Schema.optional<Schema.String>;
        readonly held_reason: Schema.optional<Schema.Literal<"verbosity_cap">>;
        readonly doc_url: Schema.optional<Schema.String>;
        readonly entry_id: Schema.optional<Schema.String>;
    }>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
/** `team` is a Linear team key, name or id, sent as typed and resolved by the server; `null` clears the override. */
export declare const SocratesSettingsTeamRequest: Schema.Struct<{
    readonly schema_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly project: Schema.optional<Schema.String>;
    readonly team: Schema.NullOr<Schema.String>;
}>;
export declare const SocratesSettingsTeamReceipt: Schema.Struct<{
    readonly project: Schema.String;
    readonly override: Schema.NullOr<Schema.Struct<{
        readonly id: Schema.String;
        readonly key: Schema.String;
    }>>;
    readonly filing_team: Schema.Struct<{
        readonly id: Schema.String;
        readonly key: Schema.String;
        readonly source: Schema.Literals<readonly ["override", "lead", "first"]>;
    }>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesSettingsTeamReceipt = typeof SocratesSettingsTeamReceipt.Type;
export declare const SocratesSettingsTeamResponse: Schema.Union<readonly [Schema.Struct<{
    readonly project: Schema.String;
    readonly override: Schema.NullOr<Schema.Struct<{
        readonly id: Schema.String;
        readonly key: Schema.String;
    }>>;
    readonly filing_team: Schema.Struct<{
        readonly id: Schema.String;
        readonly key: Schema.String;
        readonly source: Schema.Literals<readonly ["override", "lead", "first"]>;
    }>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
/** `rubric_version` must be the rubric the server scores with; `expected_version`, when sent, is the policy version the editor read. */
export declare const SocratesSettingsPolicyRequest: Schema.Struct<{
    readonly schema_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly rubric_version: Schema.String;
    readonly policy: Schema.Struct<{
        readonly gates: Schema.$Record<Schema.String, Schema.Struct<{
            readonly enabled: Schema.Boolean;
            readonly weight: Schema.Finite;
        }>>;
        readonly threshold: Schema.Finite;
        readonly verbosity: Schema.Literals<readonly ["spine", "load_bearing", "considered", "chatty", "everything"]>;
        readonly escalation: Schema.Literals<readonly ["off", "evidence", "connected_repos"]>;
        readonly auto_resolve: Schema.Boolean;
        readonly reporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
    }>;
    readonly expected_version: Schema.optional<Schema.Int>;
}>;
export type SocratesSettingsPolicyRequest = typeof SocratesSettingsPolicyRequest.Type;
/** `doc` is a Linear document id; `null` clears the Canon doc. */
export declare const SocratesSettingsCanonRequest: Schema.Struct<{
    readonly schema_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly doc: Schema.NullOr<Schema.String>;
    readonly expected_version: Schema.optional<Schema.Int>;
    readonly team: Schema.optional<Schema.String>;
}>;
export type SocratesSettingsCanonRequest = typeof SocratesSettingsCanonRequest.Type;
/** `project` is a Linear project id or name, sent as typed and resolved by the server; `enrolled: false` removes it. */
export declare const SocratesSettingsEnrolmentRequest: Schema.Struct<{
    readonly schema_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly project: Schema.String;
    readonly enrolled: Schema.Boolean;
}>;
export type SocratesSettingsEnrolmentRequest = typeof SocratesSettingsEnrolmentRequest.Type;
/** The Linear id the project resolved to, and its enrolment state after the write. */
export declare const SocratesSettingsEnrolmentReceipt: Schema.Struct<{
    readonly project: Schema.String;
    readonly enrolled: Schema.Boolean;
    readonly source: Schema.NullOr<Schema.Literals<readonly ["label", "stub"]>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesSettingsEnrolmentReceipt = typeof SocratesSettingsEnrolmentReceipt.Type;
export declare const SocratesSettingsEnrolmentResponse: Schema.Union<readonly [Schema.Struct<{
    readonly project: Schema.String;
    readonly enrolled: Schema.Boolean;
    readonly source: Schema.NullOr<Schema.Literals<readonly ["label", "stub"]>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
/** Every Linear project the app can read, and whether each is enrolled now and how (`null` when it is not). */
export declare const SocratesSettingsProjectsResult: Schema.Struct<{
    readonly projects: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
        readonly url: Schema.NullOr<Schema.String>;
        readonly enrolled: Schema.Boolean;
        readonly source: Schema.NullOr<Schema.Literals<readonly ["label", "stub"]>>;
        readonly readable: Schema.Boolean;
    }>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesSettingsProjectsResult = typeof SocratesSettingsProjectsResult.Type;
export declare const SocratesSettingsProjectsResponse: Schema.Union<readonly [Schema.Struct<{
    readonly projects: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
        readonly url: Schema.NullOr<Schema.String>;
        readonly enrolled: Schema.Boolean;
        readonly source: Schema.NullOr<Schema.Literals<readonly ["label", "stub"]>>;
        readonly readable: Schema.Boolean;
    }>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
/** What every settings write answers: the version it stored and the hash that version carries. */
export declare const SocratesSettingsReceipt: Schema.Struct<{
    readonly rubric_version: Schema.String;
    readonly policy_version: Schema.Int;
    readonly policy_hash: Schema.String;
    readonly policy: Schema.Struct<{
        readonly gates: Schema.$Record<Schema.String, Schema.Struct<{
            readonly enabled: Schema.Boolean;
            readonly weight: Schema.Finite;
        }>>;
        readonly threshold: Schema.Finite;
        readonly verbosity: Schema.Literals<readonly ["spine", "load_bearing", "considered", "chatty", "everything"]>;
        readonly escalation: Schema.Literals<readonly ["off", "evidence", "connected_repos"]>;
        readonly auto_resolve: Schema.Boolean;
        readonly reporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
    }>;
    readonly canon_doc_id: Schema.NullOr<Schema.String>;
    readonly team_canon: Schema.optional<Schema.Struct<{
        readonly team: Schema.Struct<{
            readonly id: Schema.String;
            readonly key: Schema.String;
        }>;
        readonly doc_id: Schema.NullOr<Schema.String>;
        readonly url: Schema.optional<Schema.String>;
        readonly pinned: Schema.optional<Schema.NullOr<Schema.Boolean>>;
    }>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesSettingsReceipt = typeof SocratesSettingsReceipt.Type;
export declare const SocratesSettingsWriteResponse: Schema.Union<readonly [Schema.Struct<{
    readonly rubric_version: Schema.String;
    readonly policy_version: Schema.Int;
    readonly policy_hash: Schema.String;
    readonly policy: Schema.Struct<{
        readonly gates: Schema.$Record<Schema.String, Schema.Struct<{
            readonly enabled: Schema.Boolean;
            readonly weight: Schema.Finite;
        }>>;
        readonly threshold: Schema.Finite;
        readonly verbosity: Schema.Literals<readonly ["spine", "load_bearing", "considered", "chatty", "everything"]>;
        readonly escalation: Schema.Literals<readonly ["off", "evidence", "connected_repos"]>;
        readonly auto_resolve: Schema.Boolean;
        readonly reporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
    }>;
    readonly canon_doc_id: Schema.NullOr<Schema.String>;
    readonly team_canon: Schema.optional<Schema.Struct<{
        readonly team: Schema.Struct<{
            readonly id: Schema.String;
            readonly key: Schema.String;
        }>;
        readonly doc_id: Schema.NullOr<Schema.String>;
        readonly url: Schema.optional<Schema.String>;
        readonly pinned: Schema.optional<Schema.NullOr<Schema.Boolean>>;
    }>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
/**
 * Two reads the gateway serves beside the v1 contract: their replies carry no `contract_version`, so
 * they are in neither `SOCRATES_ROUTES` nor the golden file.
 */
export declare const SOCRATES_READ_ROUTES: {
    readonly settings_detail: {
        readonly method: "GET";
        readonly path: "/v1/socrates/settings/detail";
    };
    readonly project_teams: {
        readonly method: "GET";
        readonly path: "/v1/socrates/projects/{project_id}/teams";
    };
};
/** `labels.missing` is each `<team id>/<slot>` the last label run could not create; `policy_reset` is
 *  set while the stored policy does not fit the current rubric and defaults apply in its place. */
export declare const SocratesSettingsDetailResult: Schema.Struct<{
    readonly open_epics: Schema.Int;
    readonly labels: Schema.Struct<{
        readonly state: Schema.NullOr<Schema.Literals<readonly ["installed", "provisioned", "needs_labels", "uninstalled"]>>;
        readonly missing: Schema.$Array<Schema.String>;
    }>;
    readonly projects: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly override: Schema.NullOr<Schema.Struct<{
            readonly id: Schema.String;
        }>>;
    }>>;
    readonly unreadable_projects: Schema.$Array<Schema.String>;
    readonly policy_reset: Schema.NullOr<Schema.Struct<{
        readonly stored_rubric_version: Schema.String;
        readonly current_rubric_version: Schema.String;
    }>>;
}>;
export type SocratesSettingsDetailResult = typeof SocratesSettingsDetailResult.Type;
export declare const SocratesSettingsDetailResponse: Schema.Union<readonly [Schema.Struct<{
    readonly open_epics: Schema.Int;
    readonly labels: Schema.Struct<{
        readonly state: Schema.NullOr<Schema.Literals<readonly ["installed", "provisioned", "needs_labels", "uninstalled"]>>;
        readonly missing: Schema.$Array<Schema.String>;
    }>;
    readonly projects: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly override: Schema.NullOr<Schema.Struct<{
            readonly id: Schema.String;
        }>>;
    }>>;
    readonly unreadable_projects: Schema.$Array<Schema.String>;
    readonly policy_reset: Schema.NullOr<Schema.Struct<{
        readonly stored_rubric_version: Schema.String;
        readonly current_rubric_version: Schema.String;
    }>>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
/** `project_id` is a Linear project's id or slug id, never its name. */
export declare const SocratesProjectTeamsRequest: Schema.Struct<{
    readonly project_id: Schema.String;
}>;
export declare const SocratesProjectTeamsResult: Schema.Struct<{
    readonly teams: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly key: Schema.String;
    }>>;
    readonly filing_team: Schema.Struct<{
        readonly id: Schema.String;
        readonly key: Schema.String;
        readonly source: Schema.Literals<readonly ["override", "lead", "first"]>;
    }>;
}>;
export type SocratesProjectTeamsResult = typeof SocratesProjectTeamsResult.Type;
export declare const SocratesProjectTeamsResponse: Schema.Union<readonly [Schema.Struct<{
    readonly teams: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly key: Schema.String;
    }>>;
    readonly filing_team: Schema.Struct<{
        readonly id: Schema.String;
        readonly key: Schema.String;
        readonly source: Schema.Literals<readonly ["override", "lead", "first"]>;
    }>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
/** Two routes the gateway serves beside the v1 contract, so neither is in `SOCRATES_ROUTES` nor the golden file. */
export declare const SOCRATES_SCOPE_ROUTES: {
    readonly settings_assets: {
        readonly method: "PUT";
        readonly path: "/v1/socrates/settings/assets";
    };
    readonly scope: {
        readonly method: "GET";
        readonly path: "/v1/socrates/scope";
    };
};
/** The most entries one asset list holds. */
export declare const SOCRATES_ASSETS_MAX = 50;
/** What an enrolled project owns outside Linear. */
export declare const SocratesProjectAssets: Schema.Struct<{
    readonly repos: Schema.$Array<Schema.String>;
    readonly packages: Schema.$Array<Schema.String>;
    readonly urls: Schema.$Array<Schema.String>;
    readonly surfaces: Schema.$Array<Schema.String>;
}>;
export type SocratesProjectAssets = typeof SocratesProjectAssets.Type;
/** A list left out keeps its stored value; one sent replaces it. `optionalKey`, not `optional`, so a refusal names the entry at fault. */
export declare const SocratesSettingsAssetsRequest: Schema.Struct<{
    readonly schema_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly project: Schema.String;
    readonly repos: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly packages: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly urls: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly surfaces: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>;
/** All four lists as stored after the write. */
export declare const SocratesSettingsAssetsReceipt: Schema.Struct<{
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly repos: Schema.$Array<Schema.String>;
    readonly packages: Schema.$Array<Schema.String>;
    readonly urls: Schema.$Array<Schema.String>;
    readonly surfaces: Schema.$Array<Schema.String>;
    readonly project: Schema.String;
}>;
export type SocratesSettingsAssetsReceipt = typeof SocratesSettingsAssetsReceipt.Type;
export declare const SocratesSettingsAssetsResponse: Schema.Union<readonly [Schema.Struct<{
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly repos: Schema.$Array<Schema.String>;
    readonly packages: Schema.$Array<Schema.String>;
    readonly urls: Schema.$Array<Schema.String>;
    readonly surfaces: Schema.$Array<Schema.String>;
    readonly project: Schema.String;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
/** Every actively enrolled project. `team_id` is absent until the server has read the project from Linear. */
export declare const SocratesScopeResult: Schema.Struct<{
    readonly canon_hash: Schema.optionalKey<Schema.String>;
    readonly projects: Schema.$Array<Schema.Struct<{
        readonly canon_hash: Schema.optionalKey<Schema.String>;
        readonly repos: Schema.$Array<Schema.String>;
        readonly packages: Schema.$Array<Schema.String>;
        readonly urls: Schema.$Array<Schema.String>;
        readonly surfaces: Schema.$Array<Schema.String>;
        readonly id: Schema.String;
        readonly name: Schema.String;
        readonly team_id: Schema.optionalKey<Schema.String>;
    }>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesScopeResult = typeof SocratesScopeResult.Type;
export declare const SocratesScopeResponse: Schema.Union<readonly [Schema.Struct<{
    readonly canon_hash: Schema.optionalKey<Schema.String>;
    readonly projects: Schema.$Array<Schema.Struct<{
        readonly canon_hash: Schema.optionalKey<Schema.String>;
        readonly repos: Schema.$Array<Schema.String>;
        readonly packages: Schema.$Array<Schema.String>;
        readonly urls: Schema.$Array<Schema.String>;
        readonly surfaces: Schema.$Array<Schema.String>;
        readonly id: Schema.String;
        readonly name: Schema.String;
        readonly team_id: Schema.optionalKey<Schema.String>;
    }>>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
export declare const SocratesSettingsResult: Schema.Struct<{
    readonly policy: Schema.Struct<{
        readonly rubric_version: Schema.String;
        readonly version: Schema.Int;
        readonly source: Schema.Literals<readonly ["default", "org"]>;
        readonly policy_hash: Schema.String;
        readonly policy: Schema.Struct<{
            readonly gates: Schema.$Record<Schema.String, Schema.Struct<{
                readonly enabled: Schema.Boolean;
                readonly weight: Schema.Finite;
            }>>;
            readonly threshold: Schema.Finite;
            readonly verbosity: Schema.Literals<readonly ["spine", "load_bearing", "considered", "chatty", "everything"]>;
            readonly escalation: Schema.Literals<readonly ["off", "evidence", "connected_repos"]>;
            readonly auto_resolve: Schema.Boolean;
            readonly reporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
        }>;
        readonly updated_at: Schema.NullOr<Schema.String>;
    }>;
    readonly canon: Schema.Struct<{
        readonly doc_id: Schema.NullOr<Schema.String>;
        readonly pinned: Schema.optional<Schema.NullOr<Schema.Boolean>>;
        readonly teams: Schema.optional<Schema.$Array<Schema.Struct<{
            readonly team: Schema.Struct<{
                readonly id: Schema.String;
                readonly key: Schema.String;
            }>;
            readonly doc_id: Schema.String;
            readonly pinned: Schema.NullOr<Schema.Boolean>;
            readonly updated_at: Schema.String;
        }>>>;
    }>;
    readonly enrolment: Schema.Struct<{
        readonly projects: Schema.$Array<Schema.Struct<{
            readonly id: Schema.String;
            readonly name: Schema.NullOr<Schema.String>;
            readonly source: Schema.Literals<readonly ["label", "stub"]>;
            readonly url: Schema.NullOr<Schema.String>;
        }>>;
    }>;
    readonly health: Schema.Struct<{
        readonly install: Schema.Struct<{
            readonly state: Schema.NullOr<Schema.Literals<readonly ["installed", "provisioned", "needs_labels", "uninstalled"]>>;
            readonly missing_labels: Schema.$Array<Schema.String>;
            readonly checked_at: Schema.NullOr<Schema.String>;
            readonly scopes: Schema.optional<Schema.NullOr<Schema.Struct<{
                readonly granted: Schema.$Array<Schema.String>;
                readonly missing: Schema.$Array<Schema.String>;
            }>>>;
        }>;
        readonly webhook: Schema.Struct<{
            readonly last_delivery_at: Schema.NullOr<Schema.String>;
        }>;
        readonly reconcile: Schema.Struct<{
            readonly last_at: Schema.NullOr<Schema.String>;
            readonly watermark: Schema.NullOr<Schema.String>;
        }>;
        readonly stuck: Schema.Struct<{
            readonly retrying_writes: Schema.Int;
            readonly oldest_retrying_at: Schema.NullOr<Schema.String>;
            readonly refused_entries: Schema.Int;
        }>;
    }>;
    readonly usage: Schema.Struct<{
        readonly window_days: Schema.Int;
        readonly entries: Schema.Struct<{
            readonly total: Schema.Int;
            readonly pending: Schema.Int;
            readonly filed: Schema.Int;
            readonly resolved: Schema.Int;
            readonly rejected: Schema.Int;
            readonly needs_input: Schema.Int;
        }>;
        readonly accept_rate: Schema.NullOr<Schema.Finite>;
        readonly reject_rate: Schema.NullOr<Schema.Finite>;
        readonly classifications: Schema.Struct<{
            readonly total: Schema.Int;
            readonly passed: Schema.Int;
            readonly failed: Schema.Int;
            readonly overridden: Schema.Int;
            readonly overrides: Schema.Int;
        }>;
    }>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesSettingsResult = typeof SocratesSettingsResult.Type;
export declare const SocratesSettingsResponse: Schema.Union<readonly [Schema.Struct<{
    readonly policy: Schema.Struct<{
        readonly rubric_version: Schema.String;
        readonly version: Schema.Int;
        readonly source: Schema.Literals<readonly ["default", "org"]>;
        readonly policy_hash: Schema.String;
        readonly policy: Schema.Struct<{
            readonly gates: Schema.$Record<Schema.String, Schema.Struct<{
                readonly enabled: Schema.Boolean;
                readonly weight: Schema.Finite;
            }>>;
            readonly threshold: Schema.Finite;
            readonly verbosity: Schema.Literals<readonly ["spine", "load_bearing", "considered", "chatty", "everything"]>;
            readonly escalation: Schema.Literals<readonly ["off", "evidence", "connected_repos"]>;
            readonly auto_resolve: Schema.Boolean;
            readonly reporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
        }>;
        readonly updated_at: Schema.NullOr<Schema.String>;
    }>;
    readonly canon: Schema.Struct<{
        readonly doc_id: Schema.NullOr<Schema.String>;
        readonly pinned: Schema.optional<Schema.NullOr<Schema.Boolean>>;
        readonly teams: Schema.optional<Schema.$Array<Schema.Struct<{
            readonly team: Schema.Struct<{
                readonly id: Schema.String;
                readonly key: Schema.String;
            }>;
            readonly doc_id: Schema.String;
            readonly pinned: Schema.NullOr<Schema.Boolean>;
            readonly updated_at: Schema.String;
        }>>>;
    }>;
    readonly enrolment: Schema.Struct<{
        readonly projects: Schema.$Array<Schema.Struct<{
            readonly id: Schema.String;
            readonly name: Schema.NullOr<Schema.String>;
            readonly source: Schema.Literals<readonly ["label", "stub"]>;
            readonly url: Schema.NullOr<Schema.String>;
        }>>;
    }>;
    readonly health: Schema.Struct<{
        readonly install: Schema.Struct<{
            readonly state: Schema.NullOr<Schema.Literals<readonly ["installed", "provisioned", "needs_labels", "uninstalled"]>>;
            readonly missing_labels: Schema.$Array<Schema.String>;
            readonly checked_at: Schema.NullOr<Schema.String>;
            readonly scopes: Schema.optional<Schema.NullOr<Schema.Struct<{
                readonly granted: Schema.$Array<Schema.String>;
                readonly missing: Schema.$Array<Schema.String>;
            }>>>;
        }>;
        readonly webhook: Schema.Struct<{
            readonly last_delivery_at: Schema.NullOr<Schema.String>;
        }>;
        readonly reconcile: Schema.Struct<{
            readonly last_at: Schema.NullOr<Schema.String>;
            readonly watermark: Schema.NullOr<Schema.String>;
        }>;
        readonly stuck: Schema.Struct<{
            readonly retrying_writes: Schema.Int;
            readonly oldest_retrying_at: Schema.NullOr<Schema.String>;
            readonly refused_entries: Schema.Int;
        }>;
    }>;
    readonly usage: Schema.Struct<{
        readonly window_days: Schema.Int;
        readonly entries: Schema.Struct<{
            readonly total: Schema.Int;
            readonly pending: Schema.Int;
            readonly filed: Schema.Int;
            readonly resolved: Schema.Int;
            readonly rejected: Schema.Int;
            readonly needs_input: Schema.Int;
        }>;
        readonly accept_rate: Schema.NullOr<Schema.Finite>;
        readonly reject_rate: Schema.NullOr<Schema.Finite>;
        readonly classifications: Schema.Struct<{
            readonly total: Schema.Int;
            readonly passed: Schema.Int;
            readonly failed: Schema.Int;
            readonly overridden: Schema.Int;
            readonly overrides: Schema.Int;
        }>;
    }>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
export declare const SocratesDreamAction: Schema.Literals<readonly ["retire", "demote", "fold"]>;
/** `dry_run` is required, so leaving it out never files. With `reset_tombstones` no audit runs. */
export declare const SocratesDreamRequest: Schema.Struct<{
    readonly schema_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly dry_run: Schema.Boolean;
    readonly team: Schema.optional<Schema.String>;
    readonly reset_tombstones: Schema.optional<Schema.Boolean>;
    readonly hash: Schema.optional<Schema.String>;
}>;
export type SocratesDreamRequest = typeof SocratesDreamRequest.Type;
export declare const SocratesDreamGetRequest: Schema.Struct<{
    readonly run_id: Schema.String;
}>;
export declare const SocratesDreamProposal: Schema.Struct<{
    readonly action: Schema.Literals<readonly ["retire", "demote", "fold"]>;
    readonly entry: Schema.String;
    readonly entry_hash: Schema.String;
    readonly doc: Schema.Struct<{
        readonly tier: Schema.Literals<readonly ["team", "org"]>;
        readonly team_key: Schema.optional<Schema.String>;
        readonly title: Schema.String;
        readonly url: Schema.String;
    }>;
    readonly to: Schema.optional<Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["canon", "lbd"]>;
        readonly name: Schema.String;
    }>>;
    readonly title: Schema.String;
    readonly statement: Schema.String;
    readonly reason: Schema.String;
    readonly evidence: Schema.$Array<Schema.String>;
    readonly dormant: Schema.Boolean;
    readonly candidate_id: Schema.optional<Schema.String>;
}>;
export declare const SocratesDreamResult: Schema.Struct<{
    readonly run_id: Schema.NullOr<Schema.String>;
    readonly status: Schema.Literals<readonly ["running", "done", "failed", "reset"]>;
    readonly dry_run: Schema.Boolean;
    readonly code: Schema.optional<Schema.String>;
    readonly proposals: Schema.$Array<Schema.Struct<{
        readonly action: Schema.Literals<readonly ["retire", "demote", "fold"]>;
        readonly entry: Schema.String;
        readonly entry_hash: Schema.String;
        readonly doc: Schema.Struct<{
            readonly tier: Schema.Literals<readonly ["team", "org"]>;
            readonly team_key: Schema.optional<Schema.String>;
            readonly title: Schema.String;
            readonly url: Schema.String;
        }>;
        readonly to: Schema.optional<Schema.Struct<{
            readonly kind: Schema.Literals<readonly ["canon", "lbd"]>;
            readonly name: Schema.String;
        }>>;
        readonly title: Schema.String;
        readonly statement: Schema.String;
        readonly reason: Schema.String;
        readonly evidence: Schema.$Array<Schema.String>;
        readonly dormant: Schema.Boolean;
        readonly candidate_id: Schema.optional<Schema.String>;
    }>>;
    readonly suppressed: Schema.$Array<Schema.Struct<{
        readonly action: Schema.Literals<readonly ["retire", "demote", "fold"]>;
        readonly entry: Schema.String;
        readonly entry_hash: Schema.String;
        readonly cooldown_until: Schema.String;
    }>>;
    readonly tombstones_cleared: Schema.optional<Schema.Int>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesDreamResult = typeof SocratesDreamResult.Type;
export declare const SocratesDreamResponse: Schema.Union<readonly [Schema.Struct<{
    readonly run_id: Schema.NullOr<Schema.String>;
    readonly status: Schema.Literals<readonly ["running", "done", "failed", "reset"]>;
    readonly dry_run: Schema.Boolean;
    readonly code: Schema.optional<Schema.String>;
    readonly proposals: Schema.$Array<Schema.Struct<{
        readonly action: Schema.Literals<readonly ["retire", "demote", "fold"]>;
        readonly entry: Schema.String;
        readonly entry_hash: Schema.String;
        readonly doc: Schema.Struct<{
            readonly tier: Schema.Literals<readonly ["team", "org"]>;
            readonly team_key: Schema.optional<Schema.String>;
            readonly title: Schema.String;
            readonly url: Schema.String;
        }>;
        readonly to: Schema.optional<Schema.Struct<{
            readonly kind: Schema.Literals<readonly ["canon", "lbd"]>;
            readonly name: Schema.String;
        }>>;
        readonly title: Schema.String;
        readonly statement: Schema.String;
        readonly reason: Schema.String;
        readonly evidence: Schema.$Array<Schema.String>;
        readonly dormant: Schema.Boolean;
        readonly candidate_id: Schema.optional<Schema.String>;
    }>>;
    readonly suppressed: Schema.$Array<Schema.Struct<{
        readonly action: Schema.Literals<readonly ["retire", "demote", "fold"]>;
        readonly entry: Schema.String;
        readonly entry_hash: Schema.String;
        readonly cooldown_until: Schema.String;
    }>>;
    readonly tombstones_cleared: Schema.optional<Schema.Int>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
