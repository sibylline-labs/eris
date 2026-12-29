/**
 * Build this repo's eris with Bun 1.5 in the modes the benchmark compares. eris's own build() runs unchanged;
 * only the options it hands Bun.build are overridden, so assets, stubs and defines are the shipped ones.
 *   <bun 1.5> spikes/blood/bench/build-tuned.ts jit|aot|aot-record|aot-pgo|explain <outfile> [order files, comma-separated]
 */
import { BUILD } from "../../../scripts/build";
import { build } from "../../../src/build";

const [mode, outfile, order] = process.argv.slice(2) as [string, string, string | undefined];
const extra: Record<string, object> = {
  aot: {},
  "aot-record": { aotRecordOrder: true },
  "aot-pgo": { aotOrder: order?.split(",") },
  explain: { explain: "text" },
};
const real = Bun.build.bind(Bun);
(Bun as any).build = async (o: any) => {
  if (mode === "jit") return real(o);
  if (extra[mode] === undefined) throw new Error(`unknown mode ${mode}`);
  const { bytecode: _bytecode, ...rest } = o;
  const r: any = await real({ ...rest, compile: { ...o.compile, aot: true, ...extra[mode] } } as any);
  if (mode === "explain") for (const l of r.logs) console.log(l.message ?? String(l));
  return r;
};
const t = performance.now();
await build({ ...BUILD, outfile } as any);
console.log(`${mode}: ${(Bun.file(outfile).size / 1048576).toFixed(0)} MB in ${((performance.now() - t) / 1000).toFixed(1)}s`);
