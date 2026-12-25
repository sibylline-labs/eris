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
 *  - A map or an object in a patch replaces the stored one whole, so a client
 *    that changes one entry sends the others too.
 *  - Every id is a Linear id, a UUID. No field holds a secret.
 */

import * as Schema from "effect/Schema";
import { YakVerb } from "./v2";

/** The keys an open object does not name: kept, where a plain `Schema.Struct` drops them. */
const Unnamed = Schema.Record(Schema.String, Schema.Unknown);

/** A Linear id: they are UUIDs. */
export const LinearId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { expected: "a UUID" }));

/** A cap or a window: a whole number above zero. Its ceiling is the org's plan, which the server checks. */
const Count = Schema.Int.check(Schema.isGreaterThan(0));

/** Where an org files the reports other orgs send it. `null` for the project or state is the team's default. */
export const YakVendorDestination = Schema.Struct({
  team_id: LinearId,
  project_id: Schema.NullOr(LinearId),
  state_id: Schema.NullOr(LinearId),
});
export type YakVendorDestination = typeof YakVendorDestination.Type;

/** The keys of an org's yak config a client sets. */
export const YakConfigPatch = Schema.Struct({
  team_id: Schema.optionalKey(LinearId),
  project_id: Schema.optionalKey(Schema.NullOr(LinearId)),
  state_id: Schema.optionalKey(Schema.NullOr(LinearId)),
  label_ids: Schema.optionalKey(Schema.Array(LinearId)),
  auto_route_projects: Schema.optionalKey(Schema.Boolean),
  component_label_group_id: Schema.optionalKey(Schema.NullOr(LinearId)),
  verb_label_ids: Schema.optionalKey(Schema.Record(YakVerb, Schema.optionalKey(LinearId))),
  new_issue_cap: Schema.optionalKey(Count),
  new_issue_window_minutes: Schema.optionalKey(Count),
  comments_per_cluster_cap: Schema.optionalKey(Count),
  fatal_urgent: Schema.optionalKey(Schema.Boolean),
  vendor_destination: Schema.optionalKey(Schema.NullOr(YakVendorDestination)),
});
export type YakConfigPatch = typeof YakConfigPatch.Type;

/** An org's stored yak config: where its yaks are filed, and how many. Fields
 *  past these pass through. Every optional key is absent from a server that
 *  predates it. */
export const YakConfig = Schema.StructWithRest(Schema.Struct({
  team_id: Schema.String,
  project_id: Schema.NullOr(Schema.String),
  state_id: Schema.NullOr(Schema.String),
  label_ids: Schema.Array(Schema.String),
  /** Whether a founding yak with no explicit project is routed across the team's open projects. Absent from a server that predates it. */
  auto_route_projects: Schema.optionalKey(Schema.Boolean),
  /** The Linear label group whose one child may be put on a founding yak; null applies none. Absent from a server that predates it. */
  component_label_group_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The label each verb's yaks carry; a verb with none is absent. */
  verb_label_ids: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** The most new issues filed per window. */
  new_issue_cap: Schema.optionalKey(Schema.Number),
  new_issue_window_minutes: Schema.optionalKey(Schema.Number),
  /** The most comments added to one cluster's issue. */
  comments_per_cluster_cap: Schema.optionalKey(Schema.Number),
  /** Whether a fatal yak's issue is filed as urgent. */
  fatal_urgent: Schema.optionalKey(Schema.Boolean),
  /** Where other orgs' reports are filed; null files them with the org's own yaks. */
  vendor_destination: Schema.optionalKey(Schema.NullOr(Schema.StructWithRest(Schema.Struct({ team_id: Schema.String, project_id: Schema.NullOr(Schema.String), state_id: Schema.NullOr(Schema.String) }), [Unnamed]))),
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
