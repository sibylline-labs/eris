/**
 * The passive update check: the cache window, the opt-outs and the notice's gates,
 * run against an injected fetch and a throwaway HOME.
 */

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { RELEASE_UPDATE_ROW } from "../src/cli/commands/update/opt-in";
import { REGISTRY } from "../src/cli/registry";
import { cachePath, checkForUpdate, noticeLine, printUpdateNotice, updateTarget } from "../src/cli/update-check";
import { type Sandbox, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

let sb: Sandbox;
afterEach(() => sb?.cleanup());

const npmTarget = updateTarget(REGISTRY);

function feed(latest: string | null): { fetch: typeof globalThis.fetch; calls: string[] } {
  const calls: string[] = [];
  const fetch = (async (url: unknown) => {
    calls.push(String(url));
    if (latest === null) throw new Error("offline");
    return new Response(JSON.stringify({ version: latest, tag_name: latest }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const tty = (): { stream: { write(c: string): void; isTTY: boolean }; out: string[] } => {
  const out: string[] = [];
  return { out, stream: { write: (c) => void out.push(c), isTTY: true } };
};

describe("update check", () => {
  // admits: boundary-io: a lookup inside the 24h window that still hits the network slows every command; only the cache file and the fetch count show it.
  it("looks up once, writes the cache, and answers the next run from it", async () => {
    sb = sandbox("eris-upd-");
    const env = { HOME: sb.home };
    const f = feed("0.9.0");
    const first = await checkForUpdate({ target: npmTarget, env, lookup: true, timeoutMs: 1000, current: "v0.3.0", deps: { fetch: f.fetch } });
    const second = await checkForUpdate({ target: npmTarget, env, lookup: true, timeoutMs: 1000, current: "v0.3.0", deps: { fetch: f.fetch } });
    expect({ calls: f.calls.length, first: [first.available, first.latest], second: second.available, cached: JSON.parse(readFileSync(cachePath(env), "utf8")).latest }).toEqual({
      calls: 1,
      first: [true, "v0.9.0"],
      second: true,
      cached: "v0.9.0",
    });
    expect(f.calls[0]).toBe("https://registry.npmjs.org/@sibylline-labs%2Feris/latest");
  });

  // admits: boundary-io: an offline machine that retries on every command pays the deadline each time; only a second run against a dead network shows it.
  it("remembers a failed lookup instead of retrying on the next run", async () => {
    sb = sandbox("eris-upd-");
    const env = { HOME: sb.home };
    const f = feed(null);
    for (let i = 0; i < 2; i++) await checkForUpdate({ target: npmTarget, env, lookup: true, timeoutMs: 1000, current: "v0.3.0", deps: { fetch: f.fetch } });
    expect(f.calls.length).toBe(1);
  });

  // admits: boundary-io: a source checkout or an opted-out run that still calls the registry leaks a request the operator refused; only the fetch count shows it.
  it.each([
    ["dev", {}],
    ["v0.3.0-local.abc", {}],
    ["v0.3.0", { CI: "true" }],
    ["v0.3.0", { ERIS_NO_UPDATE_CHECK: "1" }],
  ])("%s %p makes no request", async (current, extra) => {
    sb = sandbox("eris-upd-");
    const f = feed("9.9.9");
    const s = await checkForUpdate({ target: npmTarget, env: { HOME: sb.home, ...extra }, lookup: true, timeoutMs: 1000, current, deps: { fetch: f.fetch } });
    expect({ calls: f.calls.length, available: s.available, skipped: s.skipped !== null }).toEqual({ calls: 0, available: false, skipped: true });
  });

  // admits: contract: a distribution whose update verb replaces the binary must read its own GitHub releases and tell the user `eris update`, not the npm command.
  it("reads GitHub releases for a build with the in-place update verb", async () => {
    sb = sandbox("eris-upd-");
    const target = updateTarget({ ...REGISTRY, update: RELEASE_UPDATE_ROW });
    const f = feed("v1.2.0");
    const s = await checkForUpdate({ target, env: { HOME: sb.home }, lookup: true, timeoutMs: 1000, current: "v1.0.0", deps: { fetch: f.fetch } });
    expect({ source: s.source, command: s.command, url: f.calls[0], available: s.available }).toEqual({
      source: "github",
      command: "eris update",
      url: "https://api.github.com/repos/sibylline-labs/eris/releases/latest",
      available: true,
    });
  });

  // admits: contract: the notice reaching a pipe, a JSON consumer or `--version` would corrupt scripted use; only the stream and format gates keep it off.
  it("prints only on an interactive text run of a non-quiet verb", async () => {
    sb = sandbox("eris-upd-");
    const f = feed("0.9.0");
    const base = { verb: "yak", format: "text" as const, rc: 0, env: { HOME: sb.home }, registry: REGISTRY, help: false, current: "v0.3.0" };
    const cases: Array<[string, Partial<typeof base> & { isTTY?: boolean }, boolean]> = [
      ["tty", {}, true],
      ["pipe", { isTTY: false }, false],
      ["json", { format: "json" as never }, false],
      ["failed verb", { rc: 1 }, false],
      ["help", { help: true }, false],
      ["update verb", { verb: "update" }, false],
      ["doctor", { verb: "doctor" }, false],
    ];
    const got: Record<string, boolean> = {};
    for (const [name, over, _want] of cases) {
      const { stream, out } = tty();
      stream.isTTY = over.isTTY ?? true;
      await printUpdateNotice({ ...base, ...over, stderr: stream }, { fetch: f.fetch });
      got[name] = out.length > 0;
    }
    expect(got).toEqual(Object.fromEntries(cases.map(([n, , w]) => [n, w])));
  });

  it("names both versions and the command", () => {
    expect(noticeLine({ current: "v0.3.0", latest: "v0.9.0", available: true, command: "eris update", source: "github", checkedAt: null, skipped: null, error: null })).toBe(
      "eris v0.3.0 -> v0.9.0: a newer release is available. Update with: eris update\n",
    );
  });
});
