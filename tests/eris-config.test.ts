/**
 * `eris.config.ts` (src/runtime/eris-config.ts, docs/CONFIG.md): the static reader, and each command
 * that reads a repo's manifest taking either file.
 */

import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nearestErisYaml } from "../src/cli/plugin";
import { frontendTouch } from "../plugins/gate/frontend";
import { liveGit } from "../plugins/gate/git";
import { judgeMonotone } from "../plugins/gate/monotone";
import { discoverPathsSurfaces } from "../plugins/gate/surfaces";
import { resolveOrgSelection } from "../src/runtime/credentials";
import { configValue, readErisConfig } from "../src/runtime/eris-config";

setDefaultTimeout(60_000);

const ORG = "01HZZZZZZZZZZZZZZZZZZZZZZZ";
const root = realpathSync(mkdtempSync(join(tmpdir(), "eris-config-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const read = (text: string): unknown => {
  const r = readErisConfig(text);
  return r.ok ? configValue(r.node) : `${r.line}: ${r.error}`;
};

const git = (cwd: string, ...args: string[]): string => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], { env });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
};

function repo(name: string, files: Readonly<Record<string, string>>): string {
  const dir = join(root, name);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  git(root, "init", "-q", "-b", "main", dir);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  return dir;
}

describe("the static reader", () => {
  it("reads every literal form an author's formatter writes", () => {
    /** When the reader drops or changes a value (a comment, trailing comma, escape, numeric separator, `as const`), a command acts on a setting nobody wrote: observed at the value it returns. */
    const text = `import { defineConfig, type ErisConfig } from "eris/config"; // types only
/* the repo */
export default defineConfig({
  service: 'orders',
  repo: { linear_prefixes: ["AB", 'CD',], },
  runtime: { command: \`bun run "dev"\`, port: 8_870 },
  "ci": { local: { command: "x", gates: { "lint-a": { run: "y", failures: "^\\\\s*error\\\\[([^\\\\]]+)\\\\]" } } } },
  excludes: [] as const, flag: true, none: null, low: -1.5,
} satisfies ErisConfig);
`;
    expect(read(text)).toEqual({
      service: "orders",
      repo: { linear_prefixes: ["AB", "CD"] },
      runtime: { command: 'bun run "dev"', port: 8870 },
      ci: { local: { command: "x", gates: { "lint-a": { run: "y", failures: "^\\s*error\\[([^\\]]+)\\]" } } } },
      excludes: [],
      flag: true,
      none: null,
      low: -1.5,
    });
  });

  it("refuses, with its line, anything that would have to run or be guessed at", () => {
    /** When the reader skips a value it cannot read, a setting silently disappears; when it evaluates one, a checkout runs code in every eris command: observed at the refusal for each form. */
    const refused: Record<string, string> = {
      "export default {\n  a: process.env.X }": "2: 'process' is not a literal",
      "export default { a: f() }": "1: 'f' is not a literal",
      "export default { ...base }": "1: expected a plain key",
      "export default { [k]: 1 }": "1: expected a plain key",
      "export default { a }": "1: 'a' needs a value",
      "export default { a: `x${1}` }": "1: a template substitution",
      "export default { a: 1,\n a: 2 }": "2: 'a' is written twice",
      "export default { __proto__: {} }": "1: '__proto__' is not a config key",
      "export default { a: 010 }": "1: expected a literal value",
      "const a = 1;\nexport default { a: 1 }": "1: expected 'export default'",
      "export default { a: 1 };\nfetch('x')": "2: nothing may follow",
      "import './setup'; export default {}": "1: only 'import",
      "export default ['a']": "1: the config must be an object",
      "export default { a: 'x": "1: a string is never closed",
      "": "1: expected 'export default'",
    };
    for (const [text, want] of Object.entries(refused)) expect(read(text)).toStartWith(want);
    expect(read(`export default ${"[".repeat(100_000)}`)).toStartWith("1: nested deeper");
  });
});

describe("either manifest file", () => {
  const CONFIG = `export default { service: "svc", repo: { org: "${ORG}", frontend_roots: ["web"] }, discover: { language: "typescript", paths: ["src"] } };\n`;

  it("selects the org a repo acts as, and refuses a directory with both files", async () => {
    /** When the org walk reads only eris.yaml, a repo that moved to eris.config.ts acts as the machine's default org with no word said: observed at the selection a command resolves its bearer by. */
    const dir = repo("org", { "eris.config.ts": CONFIG, "src/a.ts": "" });
    const path = join(dir, "eris.config.ts");
    expect(await resolveOrgSelection({}, join(dir, "src"))).toEqual({ value: { org: ORG, source: "eris.yaml", path } });
    expect(await nearestErisYaml(join(dir, "src"))).toMatchObject({ ok: true, path, value: { service: "svc" } });

    writeFileSync(join(dir, "eris.yaml"), "service: other\n");
    expect(await resolveOrgSelection({}, dir)).toMatchObject({ slug: "org-selector-invalid" });
    expect(await nearestErisYaml(dir)).toMatchObject({ ok: false });

    writeFileSync(path, "export default { repo: { org: ORG } };\n");
    rmSync(join(dir, "eris.yaml"));
    expect(await resolveOrgSelection({}, dir)).toMatchObject({ slug: "org-selector-invalid" });
  });

  it("carries the gates' own settings across a move from eris.yaml", async () => {
    /** When a gate reads one side's file name only, moving the manifest drops the frontend roots and discover claims it declared, and the change that moves it is judged on nothing: observed at both readers over a move, and over a leaf manifest of either name. */
    const dir = repo("gates", { "eris.yaml": `service: svc\nrepo: { frontend_roots: [web] }\ndiscover: { language: typescript, paths: [src] }\n`, "web/a.tsx": "", "src/a.ts": "" });
    const base = git(dir, "rev-parse", "HEAD");
    rmSync(join(dir, "eris.yaml"));
    writeFileSync(join(dir, "eris.config.ts"), CONFIG);
    writeFileSync(join(dir, "web/a.tsx"), "1");
    writeFileSync(join(dir, "src/a.ts"), "1");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "move");
    const head = git(dir, "rev-parse", "HEAD");
    const g = liveGit(process.env);
    for (const at of [undefined, head]) {
      expect(await frontendTouch(g, dir, base, at)).toEqual({ roots: ["web"], paths: ["web/a.tsx"] });
      expect((await discoverPathsSurfaces(g, dir, base, at)).surfaces).toEqual(["svc"]);
    }
    mkdirSync(join(dir, "apps"));
    writeFileSync(join(dir, "apps/eris.config.ts"), CONFIG);
    expect(discoverPathsSurfaces(g, dir, base)).rejects.toMatchObject({ failure: { slug: "gate-burden-unresolved" } });
  });

  it("reads a ratchet moved to eris.config.ts as unchanged, and one dropped on the way as wider", async () => {
    /** When the monotone reader knows eris.yaml alone, moving a repo to eris.config.ts either blocks on every ratchet or, once the base has moved too, frees them all: observed at the verdict of a move that carries the list and of one that does not. */
    const yaml = "service: svc\nratchets: [baseline.json]\n";
    const dir = repo("ratchet", { "eris.yaml": yaml, "baseline.json": '{"n": 3}\n' });
    const base = git(dir, "rev-parse", "HEAD");
    const rows: string[] = [];
    const judge = () => judgeMonotone({ cwd: dir, base, registry: ".claude/surfaces.yml", g: liveGit(process.env), out: (l) => rows.push(l), err: () => {} });
    rmSync(join(dir, "eris.yaml"));
    writeFileSync(join(dir, "eris.config.ts"), 'export default { service: "svc", ratchets: ["baseline.json"] };\n');
    await judge();
    expect(rows.filter((r) => r.includes("\twider\t"))).toEqual([]);
    writeFileSync(join(dir, "baseline.json"), '{"n": 4}\n');
    await expect(judge()).rejects.toMatchObject({ failure: { slug: "gate-monotone-wider" } });
    writeFileSync(join(dir, "baseline.json"), '{"n": 3}\n');
    writeFileSync(join(dir, "eris.config.ts"), 'export default { service: "svc" };\n');
    await expect(judge()).rejects.toMatchObject({ failure: { slug: "gate-monotone-wider" } });
    writeFileSync(join(dir, "eris.yaml"), yaml);
    await expect(judge()).rejects.toMatchObject({ failure: { slug: "gate-ratchet-invalid" } });
  });
});
