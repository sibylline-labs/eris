/**
 * Every event `eris bus run` and `eris bus channel` log, and the logger that writes them: Hera's typed event
 * logger, so a name outside the registry is a type error at the call. Adding a log line adds its
 * event here.
 *
 * A line carries the machine id, seqs, cursors, PIDs, counts and codes. It never carries an
 * envelope, a frame, a URL, the token, or a caught error's text: an error is its `name`.
 * Hera's redaction still runs over every value.
 */

import { createHeraLogger } from "@sibylline-labs/hera/core";
import type { HeraEventLoggerSync } from "@sibylline-labs/hera/core";

export const BUS_LOG_EVENTS = [
  "bus.acked",
  "bus.attach_backoff",
  "bus.channel_attach_failed",
  "bus.channel_attached",
  "bus.channel_bound",
  "bus.channel_daemon_stale",
  "bus.channel_detached",
  "bus.channel_ensure_failed",
  "bus.channel_event",
  "bus.channel_expired",
  "bus.channel_frame",
  "bus.channel_pruned",
  "bus.channel_stopped",
  "bus.connect_failed",
  "bus.connected",
  "bus.disconnected",
  "bus.frame_refused",
  "bus.gap",
  "bus.gap_skipped",
  "bus.handed_over",
  "bus.handover_started",
  "bus.handover_timeout",
  "bus.hub_contested",
  "bus.hub_error",
  "bus.hub_lost",
  "bus.hub_refused",
  "bus.hub_settled",
  "bus.hub_unsubscribed",
  "bus.machine_rekeyed",
  "bus.replay_requested",
  "bus.request_failed",
  "bus.request_refused",
  "bus.seq_skipped",
  "bus.session_attached",
  "bus.session_detached",
  "bus.session_dropped",
  "bus.session_handed_over",
  "bus.session_paused",
  "bus.session_resumed",
  "bus.sessions_pruned",
  "bus.started",
  "bus.stopped",
  "bus.store_failed",
  "bus.wake_expired",
  "bus.wake_failed",
  "bus.wake_forked",
  "bus.wake_held",
  "bus.wake_resumed",
] as const;
export type BusLogEvent = (typeof BUS_LOG_EVENTS)[number];

/** The service name on every line. */
export const BUS_SERVICE = "eris-bus";

export type BusLog = HeraEventLoggerSync<BusLogEvent>;

/** A bus logger writing one JSON line per event to `stderr`. */
export function createBusLog(stderr: (text: string) => void): BusLog {
  return createHeraLogger({ service: BUS_SERVICE, events: BUS_LOG_EVENTS, sink: (line) => stderr(`${line}\n`) }).sync;
}

/** What a log line says about a caught error: its name, never its message. */
export const errorName = (error: unknown): string => (error instanceof Error ? error.name : "unknown");

const STORE_CODE = /^SQLITE_[A-Z_]{1,40}$/;

/** A store error's stable code (`SQLITE_FULL`), else its name; never its message. */
export function storeErrorCode(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return typeof code === "string" && STORE_CODE.test(code) ? code : errorName(error);
}
