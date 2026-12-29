/** Where an AOT eris spends its own time before a verb does any work. Compile with `bun compile`, run it many times. */
const t0 = performance.now();
const { PLUGINS } = await import("../../../plugins");
const { HANDLERS } = await import("../../../src/main");
const t1 = performance.now();
const { composeCli } = await import("../../../src/cli/compose");
const { REGISTRY } = await import("../../../src/cli/registry");
composeCli(REGISTRY, HANDLERS, PLUGINS);
const t2 = performance.now();
await import("effect/Schema");
const t3 = performance.now();
await import("eris/gates-contract");
const t4 = performance.now();
await import("../../../src/cli/gateway");
const t5 = performance.now();
await import("eris/outbound-scan");
const t6 = performance.now();
const row = { boot: t0, manifests: t1 - t0, compose: t2 - t1, effectSchema: t3 - t2, gatesContract: t4 - t3, gateway: t5 - t4, outboundScan: t6 - t5 };
console.log(JSON.stringify(row));
