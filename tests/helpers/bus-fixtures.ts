/**
 * `bus-envelope@1` values for the bus suites, built through the vendored strict decoder so a
 * fixture the contract would refuse fails here instead of passing as a hand-typed object.
 */

import * as Result from "effect/Result";
import { decodeBusEnvelope } from "eris/bus-contract";
import type { BusEnvelope } from "eris/bus-contract";

/** The tracker host an envelope URL must name; `acme` is no real workspace. */
const TRACKER = "https://linear.app";

/** A Linear issue update naming `subjects`, with a delivery id unique to `n`. */
export function busEnvelope(n: number, subjects: readonly string[] = [`linear:issue:ABC-${n}`]): BusEnvelope {
  return Result.getOrThrow(
    decodeBusEnvelope({
      envelope: "bus-envelope@1",
      type: "linear.issue",
      action: "update",
      subjects: [...subjects],
      actor: "cbeb2b49-4949-432d-83ac-e03c02c91079",
      actor_trust: "operator",
      url: `${TRACKER}/acme/issue/ABC-${n}`,
      occurred_at: "2026-11-04T10:00:00Z",
      delivery_id: `delivery-${n}`,
      facts: { state_type: "started" },
    }),
  );
}
