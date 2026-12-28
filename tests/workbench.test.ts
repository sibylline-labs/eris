/**
 * `eris workbench setup|status|uninstall` (plugins/workbench) against a stand-in for the Linear coding
 * worker's CLI on PATH (tests/helpers/coding-worker.ts), which keeps a real settings file under the
 * sandbox's HOME and follows the worker CLI's rules.
 */

import { afterAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expectFailBlock, REPO, type Sandbox, sandbox } from "./helpers/blackbox";
import { workbenchHandler } from "../plugins/workbench/workbench";
import type { VerbContext } from "../src/cli/gateway";

setDefaultTimeout(60_000);

const sb: Sandbox = sandbox("eris-workbench-");
afterAll(() => sb.cleanup());
const config = join(sb.home, ".linear", "local-coding-worker", "config.json");
/** Another agent the user set up by editing the file: setup and uninstall must leave it byte for byte. */
const THEIRS = { backend: "acp", executable: "/bin/cat", args: ["-u"], env: { THEIR_TOKEN: "kept" } };

beforeEach(() => {
  sb.fake("linear-local-coding-worker", `exec bun --no-env-file ${JSON.stringify(join(REPO, "tests", "helpers", "coding-worker.ts"))} "$@"`);
  sb.fake("opencode", "exit 0");
  mkdirSync(join(sb.home, ".linear", "local-coding-worker"), { recursive: true });
  writeFileSync(config, `${JSON.stringify({ targets: { theirs: THEIRS, "eris-tpm": { backend: "acp", executable: "/old/eris", allowUntrustedRefs: true, env: { A: "1" } } } }, null, 2)}\n`);
});

const targets = (): Record<string, any> => JSON.parse(readFileSync(config, "utf8")).targets;

describe("eris workbench", () => {
  // admits: boundary-io: the worker stores args only from a whole-target write and hides them on read; setup must write whole targets, compare against the file, keep the user's other agent and its own allowUntrustedRefs, and be idempotent.
  it("setup registers the three agents once and touches nothing else", async () => {
    const r = await sb.run(["workbench", "setup", "--yes"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("updated\teris-tpm\nadded\teris-loop\nadded\teris-review\n");
    expect(r.stderr).toContain("WARN eris-tpm holds 'env'");
    const t = targets();
    expect(t.theirs).toEqual(THEIRS);
    for (const role of ["tpm", "loop", "review"]) {
      expect(t[`eris-${role}`].backend).toBe("acp");
      expect(t[`eris-${role}`].args.slice(-2)).toEqual(["acp", role]);
      expect(existsSync(t[`eris-${role}`].executable)).toBe(true);
    }
    expect(t["eris-tpm"].allowUntrustedRefs).toBe(true);
    const before = readFileSync(config, "utf8");
    const again = await sb.run(["workbench", "setup"]);
    expect([again.status, again.stdout]).toEqual([0, "unchanged\teris-tpm\nunchanged\teris-loop\nunchanged\teris-review\n"]);
    expect(readFileSync(config, "utf8")).toBe(before);
    const status = await sb.run(["workbench", "status", "--output", "json"]);
    expect(JSON.parse(status.stdout).targets).toEqual(["tpm", "loop", "review"].map((r) => ({ name: `eris-${r}`, state: "registered" })));
  });

  // admits: boundary-io: away from a terminal, nothing may be registered without --yes, since the worker's confirmation is what setup answers for the user.
  it("setup without a terminal and without --yes changes nothing", async () => {
    const before = readFileSync(config, "utf8");
    const r = await sb.run(["workbench", "setup", "--targets", "loop"]);
    expect(r.status).toBe(3);
    expectFailBlock({ ...r, status: 1 }, "workbench-confirm-required");
    expect(readFileSync(config, "utf8")).toBe(before);
  });

  // admits: boundary-io: uninstall must remove only the Eris agents it names, so a user's own agent survives it.
  it("uninstall removes only eris agents", async () => {
    await sb.run(["workbench", "setup", "--yes"]);
    const r = await sb.run(["workbench", "uninstall", "--targets", "loop,review"]);
    expect([r.status, r.stdout]).toEqual([0, "removed\teris-loop\nremoved\teris-review\n"]);
    expect(Object.keys(targets()).sort()).toEqual(["eris-tpm", "theirs"]);
    expect(targets().theirs).toEqual(THEIRS);
  });

  // admits: boundary-io: with no worker on this machine the command must refuse with its slug before writing anything.
  it("refuses with workbench-worker-missing when there is no worker", async () => {
    sb.hideReal("linear-local-coding-worker");
    const r = await sb.run(["workbench", "status"]);
    expect(r.status).toBe(3);
    expectFailBlock({ ...r, status: 1 }, "workbench-worker-missing");
  });

  // admits: boundary-io: a build that mounts status under another row must see that name in the usage it prints and in a refusal, with the public row name never leaking through.
  it("status names the row a build mounted it under", async () => {
    const run = async (defaults: Parameters<typeof workbenchHandler>[0], argv: string[]) => {
      let stdout = "";
      let stderr = "";
      const ctx = { erisDir: REPO, env: { PATH: process.env.PATH }, stdout: { write: (t: string) => ((stdout += t), true) }, stderr: { write: (t: string) => ((stderr += t), true) }, format: "text" as const } as unknown as VerbContext;
      const rc = await workbenchHandler(defaults)(argv, ctx).catch((e: { code?: number }) => e.code ?? 1);
      return { rc, stdout, stderr };
    };
    const renamed = await run({ statusRow: "workbench agents" }, ["status", "--help"]);
    expect(renamed.rc).toBe(0);
    expect(renamed.stdout).toContain("workbench agents");
    expect(renamed.stdout).not.toContain("workbench status");
    const plain = await run({}, ["status", "--help"]);
    expect(plain.stdout).toContain("workbench status");
    const refused = await run({ statusRow: "workbench agents" }, ["status", "--bogus"]);
    expect(refused.rc).not.toBe(0);
    expect(refused.stderr).toContain("workbench agents");
    expect(refused.stderr).not.toContain("workbench status");
  });
});
