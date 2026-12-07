/**
 * A standalone process that speaks the direct sandbox transport: it reads
 * `ERIS_BUS_DIRECT`, `ERIS_BUS_LEASE` and `ERIS_BUS_URL`, connects with the lease, attaches a
 * session, subscribes to its own subject, publishes one message to it and prints the
 * `channel_event` it hears as one JSON line. It starts no daemon and opens no `bus.sock`.
 * `tests/bus-direct.test.ts` spawns it and checks what it left behind.
 */

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { directConfig, openDirect, selectTransport } from "../../plugins/bus/direct";
import { createBusLog } from "../../plugins/bus/log-events";

const transport = selectTransport(process.env, false);
if (transport.kind !== "direct") {
  console.error(`transport: ${transport.kind}`);
  process.exit(1);
}
const config = await Effect.runPromise(Effect.result(directConfig(process.env)));
if (Result.isFailure(config)) {
  console.error(`slug: ${config.failure.slug}`);
  process.exit(3);
}
const held: { link: ReturnType<typeof openDirect> } = { link: null };
const heard = new Promise<{ c_seq: number; from: string; body: string }>((resolve) => {
  const link = openDirect({
    config: config.success,
    session: { id: "probe-1", runtime: "sdk" },
    patterns: ["session:probe-1"],
    log: createBusLog((line) => process.stderr.write(line)),
    onChannelEvent: (frame) => resolve({ c_seq: frame.c_seq, from: frame.from, body: frame.message.body }),
  });
  held.link = link;
  if (link === null) {
    console.error("session refused");
    process.exit(2);
  }
  const deadline = Date.now() + 10_000;
  const tick = setInterval(async () => {
    if (link.state() === "connected") {
      const sent = link.publish({ channel: "bus-channel@1", kind: "agent.nudge", to: "session:probe-1", delivery: "queue", body: "ping" });
      if (Result.isFailure(sent)) {
        console.error(`publish: ${sent.failure.reason}`);
        process.exit(4);
      }
      clearInterval(tick);
    } else if (Date.now() > deadline) {
      console.error("not connected");
      process.exit(5);
    }
  }, 20);
});
const event = await heard;
await held.link?.stop();
console.log(JSON.stringify(event));
process.exit(0);
