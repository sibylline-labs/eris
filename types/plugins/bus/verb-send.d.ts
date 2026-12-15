/**
 * verb-send.ts — `eris bus send --to <subject> [--kind <k>] [--delivery <d>] [--reply-to <token>]
 * [--id <publish id>] [--active-within <dur>] [<body>]`: publish one `bus-channel@1` message on the
 * org's channel as the operator, over the gateway's member route (`POST /v1/bus/publish`, with the
 * `eris login` bearer). It needs no daemon, session or `bus.sock`.
 *
 * Invariants:
 *  - The message is screened (`screenPublish`: decoded under the vendored contract, then refused on
 *    any `BUS_SECRET_PREFIXES` token in the body) before the login is read or anything is sent: a
 *    credential never leaves the machine, and the refusal names the prefix, never the body.
 *  - Only the hub's 200 answer proves the write: any other answer, or none, exits non-zero.
 *    A socket publish gets no answer on success, which is why this verb publishes over HTTP.
 *  - The publish id is the hub's dedupe key: a retry with the same `--id` is answered `c_seq` 0 and
 *    delivered to nobody again.
 *
 * stdout: `<c_seq>\t<delivered>`, or with `--output json` one object `{ id, c_seq, delivered }`. A
 * `delivered` of 0 (a repeat id, or no live session the subject names) warns on stderr and exits 0.
 */
import type { VerbContext } from "../../src/cli/gateway";
export interface BusSendDeps {
    /** The body stdin would carry; tests inject it. */
    readonly stdin?: string;
}
export declare function runBusSend(args: string[], ctx: VerbContext, deps?: BusSendDeps): Promise<number>;
