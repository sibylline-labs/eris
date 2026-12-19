/**
 * The Yaks admin surface: an org's destination config, its intake status and
 * the Linear choices it can configure from. These are the bodies of
 * `GET`/`PUT /v1/yaks/config`, `GET /v1/yaks/status` and
 * `GET /v1/yaks/discovery`, as a client reads and writes them.
 *
 * Invariants:
 *  - A read shape accepts fields it does not name (`Unnamed`), so a
 *    server that answers more than this contract knows still parses, and a
 *    client that re-prints the body loses nothing.
 *  - `YakConfigPatch` names only the keys a client changes. An absent key
 *    keeps its stored value; `null` clears a nullable id. The server merges the
 *    patch over the stored config and refuses (422) a merge without a team, so
 *    an org's first patch carries `team_id`.
 *  - Every id is a Linear id, a UUID. No field holds a secret.
 */
import * as Schema from "effect/Schema";
/** A Linear id: they are UUIDs. */
export declare const LinearId: Schema.String;
/** The keys of an org's yak config a client sets. */
export declare const YakConfigPatch: Schema.Struct<{
    readonly team_id: Schema.optionalKey<Schema.String>;
    readonly project_id: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly state_id: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly label_ids: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly auto_route_projects: Schema.optionalKey<Schema.Boolean>;
    readonly component_label_group_id: Schema.optionalKey<Schema.NullOr<Schema.String>>;
}>;
export type YakConfigPatch = typeof YakConfigPatch.Type;
/** An org's stored yak config: where its yaks are filed. Fields past these
 *  (caps, per-verb and per-component label maps) pass through. */
export declare const YakConfig: Schema.StructWithRest<Schema.Struct<{
    readonly team_id: Schema.String;
    readonly project_id: Schema.NullOr<Schema.String>;
    readonly state_id: Schema.NullOr<Schema.String>;
    readonly label_ids: Schema.$Array<Schema.String>;
    /** Whether a founding yak with no explicit project is routed across the team's open projects. Absent from a server that predates it. */
    readonly auto_route_projects: Schema.optionalKey<Schema.Boolean>;
    /** The Linear label group whose one child may be put on a founding yak; null applies none. Absent from a server that predates it. */
    readonly component_label_group_id: Schema.optionalKey<Schema.NullOr<Schema.String>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type YakConfig = typeof YakConfig.Type;
/** The config as stored, with who last set it and when. */
export declare const YakStoredConfig: Schema.StructWithRest<Schema.Struct<{
    readonly config: Schema.StructWithRest<Schema.Struct<{
        readonly team_id: Schema.String;
        readonly project_id: Schema.NullOr<Schema.String>;
        readonly state_id: Schema.NullOr<Schema.String>;
        readonly label_ids: Schema.$Array<Schema.String>;
        /** Whether a founding yak with no explicit project is routed across the team's open projects. Absent from a server that predates it. */
        readonly auto_route_projects: Schema.optionalKey<Schema.Boolean>;
        /** The Linear label group whose one child may be put on a founding yak; null applies none. Absent from a server that predates it. */
        readonly component_label_group_id: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
    readonly updated_at: Schema.String;
    readonly updated_by: Schema.StructWithRest<Schema.Struct<{
        readonly kind: Schema.String;
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
    /** Display names for the ids in `config`, when the server sends them: label id to name. */
    readonly names: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
        readonly labels: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type YakStoredConfig = typeof YakStoredConfig.Type;
/** `GET /v1/yaks/config`: whether the org is configured, and its stored config when it is. */
export declare const YakConfigRead: Schema.Union<readonly [Schema.StructWithRest<Schema.Struct<{
    readonly configured: Schema.Literal<false>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>, Schema.StructWithRest<Schema.Struct<{
    readonly configured: Schema.Literal<true>;
    readonly config: Schema.StructWithRest<Schema.Struct<{
        readonly team_id: Schema.String;
        readonly project_id: Schema.NullOr<Schema.String>;
        readonly state_id: Schema.NullOr<Schema.String>;
        readonly label_ids: Schema.$Array<Schema.String>;
        /** Whether a founding yak with no explicit project is routed across the team's open projects. Absent from a server that predates it. */
        readonly auto_route_projects: Schema.optionalKey<Schema.Boolean>;
        /** The Linear label group whose one child may be put on a founding yak; null applies none. Absent from a server that predates it. */
        readonly component_label_group_id: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
    readonly updated_at: Schema.String;
    readonly updated_by: Schema.StructWithRest<Schema.Struct<{
        readonly kind: Schema.String;
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
    /** Display names for the ids in `config`, when the server sends them: label id to name. */
    readonly names: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
        readonly labels: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>]>;
export type YakConfigRead = typeof YakConfigRead.Type;
/** `GET /v1/yaks/status`: an org's intake. An unconfigured org's yaks are
 *  accepted and parked until a config exists. */
export declare const YakStatus: Schema.StructWithRest<Schema.Struct<{
    readonly configured: Schema.Boolean;
    readonly observation_count: Schema.Int;
    readonly last_filed_issue_identifier: Schema.NullOr<Schema.String>;
    /** Observations still waiting to be filed. Absent from a server that predates it. */
    readonly pending_count: Schema.optionalKey<Schema.Int>;
    /** When the longest-waiting pending observation arrived; null when none is pending. */
    readonly oldest_pending_received_at: Schema.optionalKey<Schema.NullOr<Schema.String>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type YakStatus = typeof YakStatus.Type;
export declare const YakDiscoveredTeam: Schema.StructWithRest<Schema.Struct<{
    readonly id: Schema.String;
    readonly key: Schema.String;
    readonly name: Schema.String;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type YakDiscoveredTeam = typeof YakDiscoveredTeam.Type;
export declare const YakDiscoveredProject: Schema.StructWithRest<Schema.Struct<{
    readonly id: Schema.String;
    readonly name: Schema.String;
    readonly status: Schema.StructWithRest<Schema.Struct<{
        readonly name: Schema.String;
        readonly type: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type YakDiscoveredProject = typeof YakDiscoveredProject.Type;
export declare const YakDiscoveredState: Schema.StructWithRest<Schema.Struct<{
    readonly id: Schema.String;
    readonly name: Schema.String;
    readonly type: Schema.String;
    readonly position: Schema.Number;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type YakDiscoveredState = typeof YakDiscoveredState.Type;
export declare const YakDiscoveredLabel: Schema.StructWithRest<Schema.Struct<{
    readonly id: Schema.String;
    readonly name: Schema.String;
    readonly isGroup: Schema.Boolean;
    readonly teamId: Schema.NullOr<Schema.String>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type YakDiscoveredLabel = typeof YakDiscoveredLabel.Type;
/** `GET /v1/yaks/discovery[?team_id=]`: the workspace's teams, and one team's
 *  projects, workflow states and labels (the first team's when none is named;
 *  `team_id` null and every list empty for a workspace with no teams).
 *  `default_state_id` is that team's Triage state, or null. */
export declare const YakDiscovery: Schema.StructWithRest<Schema.Struct<{
    readonly teams: Schema.$Array<Schema.StructWithRest<Schema.Struct<{
        readonly id: Schema.String;
        readonly key: Schema.String;
        readonly name: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    readonly team_id: Schema.NullOr<Schema.String>;
    readonly projects: Schema.$Array<Schema.StructWithRest<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
        readonly status: Schema.StructWithRest<Schema.Struct<{
            readonly name: Schema.String;
            readonly type: Schema.String;
        }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    readonly workflow_states: Schema.$Array<Schema.StructWithRest<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
        readonly type: Schema.String;
        readonly position: Schema.Number;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    readonly labels: Schema.$Array<Schema.StructWithRest<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
        readonly isGroup: Schema.Boolean;
        readonly teamId: Schema.NullOr<Schema.String>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    readonly default_state_id: Schema.NullOr<Schema.String>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type YakDiscovery = typeof YakDiscovery.Type;
