/**
 * verb-run.ts — `eris bus run [--detach] [--replace] [--new-machine-id] [--max-sessions <n>]`: the bus
 * daemon. It reads the `eris login` credential (which refuses a login URL that is not https, or
 * http on a loopback host: src/cli/gateway.ts), starts the daemon (daemon.ts) and
 * holds it until SIGINT or SIGTERM, or until a newer `eris bus run --replace` takes over; then it
 * stops and exits 0.
 *
 * Invariants:
 *  - stdout stays empty; the daemon's `bus.*` JSON lines and the `INFO`/`WARN` lines go to stderr,
 *    and carry no token.
 *  - Nothing is opened before the credential and the URL are accepted.
 *  - Idempotent: when a daemon already holds the bus directory, `run` names it and exits 0; with
 *    `--detach` it starts one nobody owns (singleton.ts) and exits once it answers.
 *  - `--replace` replaces only through `replaceBus`: a handover, or SIGTERM to a lock holder whose
 *    command line is an `eris bus run`; under `_ERIS_BUS_REPLACE_PID` only that PID is replaced.
 *  - The signal handlers are installed before the daemon starts and removed after it stops, so a
 *    signal during start-up still stops it cleanly instead of killing the process mid-open.
 */
import type { VerbContext } from "../../src/cli/gateway";
export declare function runBusRun(args: string[], ctx: VerbContext): Promise<number>;
