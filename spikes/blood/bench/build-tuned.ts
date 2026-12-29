/**
 * Build this repo's eris with Bun 1.5 in the modes the benchmark compares. eris's own build() runs unchanged;
 * only the options it hands Bun.build are overridden, so assets, stubs and defines are the shipped ones.
 *   <bun 1.5> spikes/blood/bench/build-tuned.ts jit|aot|aot-record|aot-pgo|aot-lean|explain <outfile> [order files, comma-separated | plugin]
 * `aot-lean` composes one plugin instead of all of them: what loading only the routed verb's manifest would buy.
 */
import { BUILD } from "../../../scripts/build";
import { build } from "../../../src/build";

const [mode, outfile, arg] = process.argv.slice(2) as [string, string, string | undefined];
const pulled = `pulled: async (ctx: any, req: any) => (await import("./doctrine/pull")).pulledTree(ctx, req)`;
const LEAN: Record<string, string> = {
  doctrine: `import p from "./doctrine";`,
  consult: `import p from "./socrates";`,
  yak: `import { yakPlugin } from "./yak"; const p = yakPlugin({ afterLogin: async () => (await import("./doctrine/pull")).seedAfterLogin() });`,
  gate: `import { gatePlugin } from "./gate"; const p = gatePlugin({ ${pulled} });`,
};
const lean = {
  name: "lean",
  setup(b: any) {
    b.onLoad({ filter: /[/]plugins[/]index[.]ts$/ }, () => ({ loader: "ts", contents: `${LEAN[arg!]}\nexport const PLUGINS: any[] = [p];\nexport const ACP_DEFAULTS: any = {}, ASK_DEFAULTS: any = {}, LOOP_DEFAULTS: any = {};` }));
  },
};
const extra: Record<string, object> = {
  aot: {},
  "aot-record": { aotRecordOrder: true },
  "aot-pgo": { aotOrder: arg?.split(",") },
  "aot-lean": {},
  explain: { explain: "text" },
};
const real = Bun.build.bind(Bun);
(Bun as any).build = async (o: any) => {
  if (mode === "jit") return real(o);
  if (extra[mode] === undefined) throw new Error(`unknown mode ${mode}`);
  const { bytecode: _bytecode, ...rest } = o;
  const r: any = await real({ ...rest, plugins: mode === "aot-lean" ? [lean, ...o.plugins] : o.plugins, compile: { ...o.compile, aot: true, ...extra[mode] } } as any);
  if (mode === "explain") for (const l of r.logs) console.log(l.message ?? String(l));
  return r;
};
const t = performance.now();
await build({ ...BUILD, outfile } as any);
console.log(`${mode}: ${(Bun.file(outfile).size / 1048576).toFixed(0)} MB in ${((performance.now() - t) / 1000).toFixed(1)}s`);
