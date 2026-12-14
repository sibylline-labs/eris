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

/** The keys an open object does not name: kept, where a plain `Schema.Struct` drops them. */
const Unnamed = Schema.Record(Schema.String, Schema.Unknown);

/** A Linear id: they are UUIDs. */
export const LinearId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { expected: "a UUID" }));

/** The keys of an org's yak config a client sets. */
export const YakConfigPatch = Schema.Struct({
  team_id: Schema.optionalKey(LinearId),
  project_id: Schema.optionalKey(Schema.NullOr(LinearId)),
  state_id: Schema.optionalKey(Schema.NullOr(LinearId)),
  label_ids: Schema.optionalKey(Schema.Array(LinearId)),
  auto_route_projects: Schema.optionalKey(Schema.Boolean),
  component_label_group_id: Schema.optionalKey(Schema.NullOr(LinearId)),
});
export type YakConfigPatch = typeof YakConfigPatch.Type;

/** An org's stored yak config: where its yaks are filed. Fields past these
 *  (caps, per-verb and per-component label maps) pass through. */
export const YakConfig = Schema.StructWithRest(Schema.Struct({
  team_id: Schema.String,
  project_id: Schema.NullOr(Schema.String),
  state_id: Schema.NullOr(Schema.String),
  label_ids: Schema.Array(Schema.String),
  /** Whether a founding yak with no explicit project is routed across the team's open projects. Absent from a server that predates it. */
  auto_route_projects: Schema.optionalKey(Schema.Boolean),
  /** The Linear label group whose one child may be put on a founding yak; null applies none. Absent from a server that predates it. */
  component_label_group_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
}), [Unnamed]);
export type YakConfig = typeof YakConfig.Type;

/** The config as stored, with who last set it and when. */
export const YakStoredConfig = Schema.StructWithRest(Schema.Struct({
  config: YakConfig,
  updated_at: Schema.String,
  updated_by: Schema.StructWithRest(Schema.Struct({ kind: Schema.String, id: Schema.String, name: Schema.String }), [Unnamed]),
  /** Display names for the ids in `config`, when the server sends them: label id to name. */
  names: Schema.optionalKey(Schema.StructWithRest(Schema.Struct({ labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)) }), [Unnamed])),
}), [Unnamed]);
export type YakStoredConfig = typeof YakStoredConfig.Type;

/** `GET /v1/yaks/config`: whether the org is configured, and its stored config when it is. */
export const YakConfigRead = Schema.Union([
  Schema.StructWithRest(Schema.Struct({ configured: Schema.Literal(false) }), [Unnamed]),
  Schema.StructWithRest(Schema.Struct({ ...YakStoredConfig.schema.fields, configured: Schema.Literal(true) }), [Unnamed]),
]);
export type YakConfigRead = typeof YakConfigRead.Type;

/** `GET /v1/yaks/status`: an org's intake. An unconfigured org's yaks are
 *  accepted and parked until a config exists. */
export const YakStatus = Schema.StructWithRest(Schema.Struct({
  configured: Schema.Boolean,
  observation_count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  last_filed_issue_identifier: Schema.NullOr(Schema.String),
  /** Observations still waiting to be filed. Absent from a server that predates it. */
  pending_count: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** When the longest-waiting pending observation arrived; null when none is pending. */
  oldest_pending_received_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
}), [Unnamed]);
export type YakStatus = typeof YakStatus.Type;

export const YakDiscoveredTeam = Schema.StructWithRest(Schema.Struct({ id: Schema.String, key: Schema.String, name: Schema.String }), [Unnamed]);
export type YakDiscoveredTeam = typeof YakDiscoveredTeam.Type;

export const YakDiscoveredProject = Schema.StructWithRest(Schema.Struct({ id: Schema.String, name: Schema.String, status: Schema.StructWithRest(Schema.Struct({ name: Schema.String, type: Schema.String }), [Unnamed]) }), [Unnamed]);
export type YakDiscoveredProject = typeof YakDiscoveredProject.Type;

export const YakDiscoveredState = Schema.StructWithRest(Schema.Struct({ id: Schema.String, name: Schema.String, type: Schema.String, position: Schema.Number }), [Unnamed]);
export type YakDiscoveredState = typeof YakDiscoveredState.Type;

export const YakDiscoveredLabel = Schema.StructWithRest(Schema.Struct({ id: Schema.String, name: Schema.String, isGroup: Schema.Boolean, teamId: Schema.NullOr(Schema.String) }), [Unnamed]);
export type YakDiscoveredLabel = typeof YakDiscoveredLabel.Type;

/** `GET /v1/yaks/discovery[?team_id=]`: the workspace's teams, and one team's
 *  projects, workflow states and labels (the first team's when none is named;
 *  `team_id` null and every list empty for a workspace with no teams).
 *  `default_state_id` is that team's Triage state, or null. */
export const YakDiscovery = Schema.StructWithRest(Schema.Struct({
  teams: Schema.Array(YakDiscoveredTeam),
  team_id: Schema.NullOr(Schema.String),
  projects: Schema.Array(YakDiscoveredProject),
  workflow_states: Schema.Array(YakDiscoveredState),
  labels: Schema.Array(YakDiscoveredLabel),
  default_state_id: Schema.NullOr(Schema.String),
}), [Unnamed]);
export type YakDiscovery = typeof YakDiscovery.Type;
