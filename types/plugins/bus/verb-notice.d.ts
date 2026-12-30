/**
 * verb-notice.ts — `eris bus notice <topic>/<host> [--action emitted|cleared] [--tag <slug>]
 * [--source <slug>] [--id <delivery-id>] [--output json]`: emit one content-free `host.notice`
 * `bus-envelope@1` event onto the org's bus over `POST /v1/bus/host-notices` (with the `eris login`
 * bearer). Needs no daemon, session or `bus.sock`.
 *
 * Invariants:
 *  - The target `<topic>/<host>`, `--action`, `--tag`, `--source`, and `--id` are validated and
 *    strictly decoded under `decodeBusEnvelope` before reading the login or sending anything.
 *  - Emits both `host:notice:<topic>/<host>` and `host:machine:<host>` so fleet-wide (`host:notice:*`,
 *    default-included by `--preset tpm`), topic-wide (`host:notice:change/*`), exact
 *    (`host:notice:change/<host>`), and host-wide (`host:machine:<host>`) subscriptions all match.
 *  - Only the gateway's 202 answer proves the enqueue: any other answer, or none, exits non-zero.
 */
import { type VerbContext } from "../../src/cli/gateway";
export declare function runBusNotice(args: string[], ctx: VerbContext): Promise<number>;
