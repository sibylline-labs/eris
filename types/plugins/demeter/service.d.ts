/** `DemeterAdapter`: one method per `/v1/demeter` route eris calls, and the label catalog a trigger create resolves names in. */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { ErisError } from "@sibylline-labs/hera/cli";
import type { DemeterConnector, DemeterConnectorSource, DemeterConnectorTest, DemeterConnectorView, DemeterGithubView, DemeterInstallStart, DemeterRun, DemeterRunPage, DemeterSettings, DemeterTemplate, DemeterTriggerDeleted, DemeterTriggerRecord, LinearLabelCatalog } from "./contract";
/** An OpenCode model as the service takes it. */
export interface DemeterModel {
    readonly id: string;
    readonly providerID: string;
    readonly variant?: string;
}
export interface DemeterStartRunBody {
    readonly repo: string;
    readonly prompt: string;
    readonly budget_micro_usd?: number | undefined;
    readonly idempotency_key?: string | undefined;
    /** Absent: the service's default model. */
    readonly model?: DemeterModel | undefined;
    /** Absent: the service's 45 minutes. */
    readonly max_wall_seconds?: number | undefined;
}
export interface DemeterExchangeBody {
    readonly code: string;
    readonly state: string;
    readonly cookie_state: string;
    readonly installation_id?: number | undefined;
}
export interface DemeterRunsQuery {
    readonly status?: string | undefined;
    readonly limit?: number | undefined;
    readonly cursor?: string | undefined;
}
export interface DemeterAttach {
    readonly password: Redacted.Redacted<string>;
    readonly expiresAt: string;
    /** The run's `opencode serve`, on the same origin as the login. */
    readonly serverUrl: string;
}
type Call<A> = Effect.Effect<A, ErisError>;
export interface DemeterAdapterShape {
    readonly getSettings: () => Call<DemeterSettings>;
    readonly putSettings: (settings: DemeterSettings) => Call<DemeterSettings>;
    readonly github: () => Call<DemeterGithubView>;
    readonly githubInstallStart: (mode?: "install" | "authorize") => Call<typeof DemeterInstallStart.Type>;
    readonly githubInstallExchange: (body: DemeterExchangeBody) => Call<DemeterGithubView>;
    readonly githubSetRepos: (repos: ReadonlyArray<string>) => Call<DemeterGithubView>;
    readonly githubUnbind: (installationId?: number) => Call<DemeterGithubView>;
    readonly listTemplates: () => Call<ReadonlyArray<DemeterTemplate>>;
    readonly warmTemplate: (repo: string) => Call<DemeterTemplate>;
    readonly refreshTemplate: (repo: string) => Call<DemeterTemplate>;
    readonly listTriggers: () => Call<ReadonlyArray<DemeterTriggerRecord>>;
    /** The org's Linear teams and one team's labels; the first team's when `teamId` is absent. */
    readonly labelCatalog: (teamId?: string) => Call<LinearLabelCatalog>;
    readonly createTrigger: (spec: Readonly<Record<string, unknown>>) => Call<DemeterTriggerRecord>;
    /** With `version` (the `updated_at` read), a trigger saved since is refused, not overwritten. */
    readonly replaceTrigger: (id: string, spec: Readonly<Record<string, unknown>>, version?: string) => Call<DemeterTriggerRecord>;
    readonly deleteTrigger: (id: string) => Call<typeof DemeterTriggerDeleted.Type>;
    readonly listConnectors: () => Call<ReadonlyArray<DemeterConnector>>;
    readonly getConnector: (slug: string) => Call<DemeterConnectorView>;
    /** The connector as an edit sends it back: every field the server sent. */
    readonly readConnector: (slug: string) => Call<DemeterConnectorSource>;
    /** `secret` is unwrapped into the request body alone. */
    readonly createConnector: (spec: Readonly<Record<string, unknown>>, secret: Redacted.Redacted<string> | null) => Call<DemeterConnector>;
    /** Replace the connector read at `version`; one saved since is refused. Without `secret`, the service keeps a static connector's own. */
    readonly replaceConnector: (slug: string, version: number, spec: Readonly<Record<string, unknown>>, secret: Redacted.Redacted<string> | null) => Call<DemeterConnector>;
    readonly rotateConnectorSecret: (slug: string, secret: Redacted.Redacted<string>) => Call<DemeterConnector>;
    readonly testConnector: (slug: string, repo?: string) => Call<DemeterConnectorTest>;
    readonly deleteConnector: (slug: string) => Call<typeof DemeterTriggerDeleted.Type>;
    readonly startRun: (body: DemeterStartRunBody) => Call<DemeterRun>;
    readonly listRuns: (query: DemeterRunsQuery) => Call<DemeterRunPage>;
    readonly getRun: (runId: string) => Call<DemeterRun>;
    readonly cancelRun: (runId: string) => Call<DemeterRun>;
    readonly attachRun: (runId: string) => Call<DemeterAttach>;
}
declare const DemeterAdapter_base: Context.ServiceClass<DemeterAdapter, "eris/adapters/DemeterAdapter", DemeterAdapterShape>;
export declare class DemeterAdapter extends DemeterAdapter_base {
    static get current(): Effect.Effect<DemeterAdapterShape, never, DemeterAdapter>;
}
export {};
