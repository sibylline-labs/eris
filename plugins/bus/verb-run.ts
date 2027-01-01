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

import { homedir } from "node:os";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { info } from "../../src/cli/gateway";
import { startBus } from "./daemon";
import type { BusPaths } from "./daemon";
import { SESSIONS_CEILING } from "./local-wire";
import { describeDaemon, lockHolder, probeDaemon, replaceBus, selfIdentity, startDetached, staleWarning, staleness } from "./singleton";
import { readDeviceId } from "./machine-id";
import { loginCredential } from "../../src/cli/gateway";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { busTargetFor, daemonEnv, ensureFor } from "./verb-common";
import type { BusTarget } from "./verb-common";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus run")}

Run this machine's bus daemon: hold the connection to the gateway's bus, store
each pushed event in bus.sqlite before it is acked to the hub, and serve
bus.sock, where sessions attach, subscribe and ack. A dropped connection
reconnects with backoff (1 s doubling to 30 s).

One daemon per bus directory, and one directory per org: the default org's
is $ERIS_BUS_DIR, else ~/.eris; another signed-in org's (ERIS_ORG, or repo.org
in eris.yaml) is orgs/<org id> under it. When one is already running, this
prints which (pid, version, uptime) and exits 0.
eris bus subscribe, ack and channel start one on their own when none answers,
so a session never needs to run this first.

Flags:
  --detach     Start the daemon in the background, owned by no terminal or
               session (stderr appended to bus.log), and exit 0 once it
               answers; exit 0 at once when one is already running
  --replace    Take over from the running daemon: it hands over (its hub
               connection stays open until this one's replaces it, so no
               event is missed) and exits 0. A daemon too old to hand over is
               stopped with SIGTERM. With --detach, a replace that cannot
               take over fails bus-start-failed, and bus.log says why
  --new-machine-id
               --replace, with a new machine id: for a machine copied or
               restored from another, whose copied store connects as that one,
               so each replaces the other. The new id starts at the newest
               event, and the store's channel sessions bind again
  --max-sessions <n>
               --replace, holding at most <n> sessions, 1 to ${SESSIONS_CEILING} (64 when
               never set). The bus directory remembers it, so later daemons,
               the ones other verbs start included, keep it until it is set again

Without --detach it runs in the foreground until SIGINT (Ctrl-C) or SIGTERM,
or until another eris bus run --replace takes over. Signed in with 'eris
login' (or ERIS_YAKS_TOKEN with ERIS_YAKS_URL). The token goes only to the
login URL's /v1/bus/connect. Logs are JSON lines on stderr; nothing is printed
on stdout.

Exit status: 0 stopped, handed over, or already running; 3 not signed in
(eris-login-required, yak-url-unresolved, org-not-signed-in), an unusable org
selector (org-selector-invalid), a login URL that is not https, or
http on a loopback host (login-url-refused), a daemon that holds the lock but
does not answer (bus-unresponsive), a detached start that failed
(bus-start-failed), a replace that could not take over (bus-handover-failed),
a socket path too long (bus-socket-path), or a store written by a newer eris
(bus-store-version) or holding an unreadable machine id (bus-store-corrupt).
See docs/BUS.md.
`;

const SIGNALS = ["SIGINT", "SIGTERM"] as const;

/** Resolves on the first SIGINT or SIGTERM once installed; `dispose` restores the default handling. */
function signalLatch(): { readonly received: Promise<void>; dispose(): void } {
  let fire: () => void = () => {};
  const received = new Promise<void>((resolve) => {
    fire = resolve;
  });
  const onSignal = (): void => fire();
  for (const s of SIGNALS) process.on(s, onSignal);
  return {
    received,
    dispose() {
      for (const s of SIGNALS) process.off(s, onSignal);
    },
  };
}

/** Name the daemon that holds `paths` (waiting up to 5 s for one still starting) and succeed. */
const alreadyRunning = fn("BusCli.alreadyRunning")(function* (ctx: VerbContext, paths: BusPaths) {
  const until = Date.now() + 5000;
  for (;;) {
    const probe = yield* probeDaemon(paths.socket);
    if (probe.kind === "running" || probe.kind === "legacy") {
      // A detached daemon's stderr is bus.log, which holds JSON log lines only.
      if (ctx.env._ERIS_BUS_DETACHED !== undefined) return;
      const status = probe.kind === "running" ? probe.status : null;
      info(`${describeDaemon(status, new Date())} is already running for ${paths.dir}`, ctx.stderr);
      const self = selfIdentity();
      if (status === null) info(staleWarning("legacy", self), ctx.stderr);
      else if (staleness(status, self) !== "same") info(staleWarning(status, self), ctx.stderr);
      return;
    }
    if (Date.now() >= until) {
      return yield* ErisError.precondition("bus-unresponsive", {
        what: `a daemon holds ${paths.lock} but nothing answered on ${paths.socket}`,
        fix: "Replace it: eris bus run --replace --detach",
        docs: "docs/ERRORS.md#bus-unresponsive",
      });
    }
    yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
  }
});

/** The PID an automatic replace (singleton.ts) limits this run to. */
function replacePid(ctx: VerbContext): number | undefined {
  const raw = ctx.env._ERIS_BUS_REPLACE_PID;
  const pid = raw === undefined ? NaN : Number(raw);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

const RunArgs = Schema.Struct({
  maxSessions: Schema.optionalKey(
    Schema.NumberFromString.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: SESSIONS_CEILING }, { expected: `--max-sessions as a whole number from 1 to ${SESSIONS_CEILING}` })),
  ),
});

/** `--detach`: ensure one runs (or, with `--replace`, start a replacing one) and name it. */
const runDetached = fn("BusCli.runDetached")(function* (ctx: VerbContext, target: BusTarget, replace: boolean, replaceArgs: readonly string[], home: string) {
  const paths = target.paths;
  if (!replace) {
    const ensured = yield* ensureFor(ctx);
    const verb = ensured.action === "found" ? "is running" : ensured.action === "started" ? "started" : "replaced the stale daemon";
    info(`${describeDaemon(ensured.status, new Date())} ${verb} for ${paths.dir}`, ctx.stderr);
    return;
  }
  yield* loginCredential(ctx.env, home);
  const before = yield* probeDaemon(paths.socket);
  // A legacy daemon reports no status: the lock names it.
  const oldPid = before.kind === "running" ? before.status.pid : (lockHolder(paths) ?? undefined);
  const { _ERIS_BUS_REPLACE_PID: _drop, ...env } = ctx.env;
  const status = yield* startDetached(paths, daemonEnv(target, env), oldPid, undefined, undefined, replaceArgs);
  info(`${describeDaemon(status, new Date())} ${oldPid === undefined ? "started" : `replaced pid ${oldPid}`} for ${paths.dir}`, ctx.stderr);
});

export async function runBusRun(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus run", args, ctx, { help: HELP });
  if (a === null) return 0;
  const home = ctx.env.HOME ?? homedir();
  const newMachineId = a.flags["--new-machine-id"] === true;
  const asked = a.flags["--max-sessions"];
  const replace = newMachineId || asked !== undefined || a.flags["--replace"] === true || replacePid(ctx) !== undefined;
  const detach = a.flags["--detach"] === true;
  const verb = HeraCli.verb({
    name: "eris bus run",
    slug: "bus-usage",
    args: RunArgs,
    handler: ({ maxSessions }) =>
      fn("BusCli.run")(function* () {
        const target = yield* busTargetFor(ctx);
        const paths = target.paths;
        if (detach) {
          const replaceArgs = ["--replace", ...(newMachineId ? ["--new-machine-id"] : []), ...(maxSessions === undefined ? [] : ["--max-sessions", String(maxSessions)])];
          return yield* runDetached(ctx, target, replace, replaceArgs, home);
        }
        const login = yield* loginCredential(ctx.env, home);
        if (replace) {
          const replaced = yield* replaceBus({ paths, onlyPid: replacePid(ctx), warn: (line) => info(line, ctx.stderr) });
          if (replaced.kind === "peer") return yield* alreadyRunning(ctx, paths);
        }
        const latch = signalLatch();
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const started = yield* Effect.result(startBus({ dir: paths.dir, identity: selfIdentity(), login, deviceId: readDeviceId(home), newMachineId, maxSessions, stderr: (t) => void ctx.stderr.write(t) }));
            if (started._tag === "Failure") {
              if (started.failure.slug === "bus-already-running") return yield* alreadyRunning(ctx, paths);
              return yield* Effect.fail(started.failure);
            }
            const handle = started.success;
            yield* Effect.promise(() => Promise.race([latch.received, handle.handedOver]));
            yield* Effect.promise(() => handle.stop());
          }),
          Effect.sync(() => latch.dispose()),
        );
      })(),
  });
  return verb.run(asked === undefined ? {} : { maxSessions: asked }, heraCtx(ctx));
}
