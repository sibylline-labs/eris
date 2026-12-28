/**
 * What a shell start loads: `eris completion bash|zsh` runs from a shell's rc file, and `eris --version`
 * from prompts and setup scripts, so none of them may load Hera or Effect before a handler runs.
 *
 * The check observes the modules the start path loads (tests/helpers/module-trace.ts), not how long they
 * take. A CPU limit on a hosted runner measured the runner as much as eris: the same commit read 32 ms on
 * one runner and 53 ms on another, and a bare program timed beside it did not move with it. A module that
 * loads is a fact of the import graph, so the same commit gives the same answer on every runner, and an
 * eager import turns it red: about 39 modules load today and about 159 with `import "effect/Schema"` in a manifest.
 */

import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkoutOnly, REPO, type Sandbox, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

/** A package a handler needs and a shell start must not: Effect, its scoped packages, and Hera. */
const HEAVY = /[\\/]node_modules[\\/](?:\.bun[\\/][^\\/]+[\\/]node_modules[\\/])?(?:effect|@effect|@sibylline-labs[\\/]hera)[\\/]/;
/** Hera's own loader inside this repo: reaching it loads Hera. */
const GATEWAY = /[\\/]src[\\/]cli[\\/]gateway\.ts$/;

let sb: Sandbox;
beforeAll(() => {
  sb = sandbox("eris-startup-");
});
afterAll(() => sb.cleanup());

describe.skipIf(checkoutOnly("it traces the checkout's own module loads; the binary bundles the same graph"))("what a shell start loads", () => {
  // admits: boundary-io: an eager import of Hera or Effect from a manifest or the SDK loads those packages into every shell start, and only running the start path shows it.
  it.each([
    ["src/main.ts", ["--version"], "eris "],
    ["src/main.ts", ["completion", "bash"], "complete "],
    ["src/main.ts", ["completion", "zsh"], "compdef"],
    // A distribution's entry imports `eris/sdk`, so this row holds the SDK's own imports to the same rule.
    ["examples/distribution/main.ts", ["completion", "bash"], "complete "],
  ])("%s %p loads neither Hera nor Effect", async (entry, argv, marker) => {
    /** When start-up imports a package only a handler needs, every new shell waits for it: observed as the module the process loads. */
    const trace = join(sb.dir, `trace-${entry.replaceAll("/", "-")}-${argv.join("-")}.txt`);
    const p = Bun.spawn([process.execPath, "--no-env-file", "--config=/dev/null", "--preload", join(REPO, "tests", "helpers", "module-trace.ts"), join(REPO, entry), ...argv], {
      cwd: sb.dir,
      env: { PATH: process.env.PATH ?? "", HOME: sb.dir, _ERIS_SHIM_DIR: REPO, ERIS_MODULE_TRACE: trace },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, status] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    expect({ status, printed: out.includes(marker), err: status === 0 ? "" : err }).toEqual({ status: 0, printed: true, err: "" });
    const loaded = readFileSync(trace, "utf8").split("\n").filter((line) => line !== "");
    // Guard the instrument: a trace that recorded nothing would pass every assertion below.
    expect(loaded.some((path) => path.endsWith(join(REPO, entry)))).toBe(true);
    process.stderr.write(`${entry} ${argv.join(" ")}: ${loaded.length} modules loaded\n`);
    expect(loaded.filter((path) => HEAVY.test(path) || GATEWAY.test(path)).map((path) => path.replace(`${REPO}/`, "")).slice(0, 5)).toEqual([]);
  });
});
