/**
 * `eris org-skills install`: the org's Gates `skills_repo` fetched with the user's own
 * git into `~/.eris/skills/<orgId>/`, linted, and linked; a home bound to one org refuses another org
 * unless `--project` or `--switch-global` says which is meant.
 *
 * The gateway is a loopback serving the two policy reads. The skills repos
 * are bare repositories under a `file://` base (`ERIS_SKILLS_REMOTE_BASE`), so the clone runs through
 * real git. Bearers are assembled at runtime so no literal trips a secret scanner.
 */

import { afterAll, afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { computeGatesBundleSha, type GatesOrgBundle, type GatesSettings } from "eris/gates-contract";
import { CliExit, nodeRunner, type Runner } from "../src/cli/gateway";
import { runOrgSkills } from "../plugins/org-skills/org-skills";
import { startRegistry, type Answer, type Recorded, type Registry } from "./helpers/loopback";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const B64 = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
const ORG_A = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const ORG_B = "01J0AAAAAAAAAAAAAAAAAAAAAB";
const bearer = (org: string) => ["sib", org, B64].join("_");
const GIT_ID = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false"];

const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "eris-org-skills-")));
const registries: Registry[] = [];
afterEach(async () => {
  for (const r of registries.splice(0)) await r.close();
});
afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", [...GIT_ID, ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

type Tree = Record<string, string>;
const GOOD: Tree = {
  "skills/shape/SKILL.md": "---\nname: shape\nkind: rubric\n---\nrubric\n",
  "skills/check/SKILL.md": "---\nname: check\nkind: gate\n---\njudges shape@1\n",
  "skills/calm/SKILL.md": "---\nname: calm\nkind: mode\n---\nbody\n",
  "agents/impl.md": "---\nname: impl\nskills: [shape]\n---\nbody\n",
  "rules/careful.md": "# careful\n",
  "rules/playbooks/careful.md": "# depth\n",
  "opencode/agents/impl.md": "---\nmode: subagent\n---\nbody\n",
};

/** A bare repo at `<remotes>/<owner/repo>.git` holding `tree`. */
function remote(remotes: string, slug: string, tree: Tree): void {
  const work = join(remotes, "work", slug);
  mkdirSync(work, { recursive: true });
  git(work, "init", "-q");
  for (const [rel, body] of Object.entries(tree)) {
    mkdirSync(dirname(join(work, rel)), { recursive: true });
    writeFileSync(join(work, rel), body);
  }
  git(work, "add", "-A");
  git(work, "commit", "-qm", "seed");
  const bare = join(remotes, `${slug}.git`);
  mkdirSync(dirname(bare), { recursive: true });
  git(remotes, "clone", "-q", "--bare", work, bare);
}

let liveBundle: GatesOrgBundle;
const BUNDLE = {
  active: "business-as-usual",
  postures: { "business-as-usual": { name: "Business as usual", bullets: ["The default."], policy: { profile_default: "spine" } } },
  profiles: { spine: ["understand-scope", "final-gates"] },
  loops: {},
} as unknown as GatesOrgBundle;
liveBundle = BUNDLE;

/** The two policy reads for an org whose skills live in `skillsRepo` (undefined: the org named none). */
async function settingsAnswer(r: Recorded, skillsRepo: string | undefined): Promise<Answer> {
  const settings: GatesSettings = { staleness: "soft", ci: { check_profile_in_ci: "on", untracked_prs: "block", bot_allowlist: [] }, ...(skillsRepo === undefined ? {} : { skills_repo: skillsRepo }) };
  const bundle_sha = await computeGatesBundleSha(liveBundle, settings);
  const contract = "gates-contract/v1.5";
  if (r.path === "/v1/gates/policy") return { status: 200, body: JSON.stringify({ contract, bundle: liveBundle, bundle_sha }) };
  if (r.path === "/v1/gates/settings") return { status: 200, body: JSON.stringify({ contract, settings, bundle_sha }) };
  return { status: 404, body: "{}" };
}

interface World {
  root: string;
  home: string;
  a: string;
  b: string;
  remotes: string;
  reg: Registry;
  settingsDown: { on: boolean };
  gitEnvs: Record<string, string | undefined>[];
}

async function world(trees: { a?: Tree; b?: Tree } = {}): Promise<World> {
  const root = realpathSync(mkdtempSync(join(sandbox, "w-")));
  const home = join(root, "home");
  mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
  const remotes = join(root, "remotes");
  remote(remotes, "sibylline-labs/harness", trees.a ?? GOOD);
  remote(remotes, "acme/private-harness", trees.b ?? GOOD);
  const repo = (name: string, org?: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q");
    writeFileSync(join(dir, "eris.yaml"), org === undefined ? `service: ${name}\n` : `service: ${name}\nrepo:\n  org: ${org}\n`);
    git(dir, "add", "eris.yaml");
    git(dir, "commit", "-qm", "init");
    return dir;
  };
  const settingsDown = { on: false };
  const reg = await startRegistry((r: Recorded) => {
    if (settingsDown.on && r.path.startsWith("/v1/gates/settings")) return { status: 503, body: "{}" };
    return settingsAnswer(r, r.authorization === `Bearer ${bearer(ORG_B)}` ? "acme/private-harness" : undefined);
  });
  registries.push(reg);
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: reg.url, token: bearer(ORG_A), orgs: { [ORG_B]: { url: reg.url, token: bearer(ORG_B) } } }), {
    mode: 0o600,
  });
  return { root, home, a: repo("repo-a"), b: repo("repo-b", ORG_B), remotes, reg, settingsDown, gitEnvs: [] };
}

interface Run {
  rc: number;
  stdout: string;
  stderr: string;
}

async function install(w: World, cwd: string, ...flags: string[]): Promise<Run> {
  return installWith(w, cwd, {}, ...flags);
}

async function installWith(w: World, cwd: string, extra: Record<string, string>, ...flags: string[]): Promise<Run> {
  let stdout = "";
  let stderr = "";
  const env = { PATH: process.env.PATH, HOME: w.home, ERIS_SKILLS_REMOTE_BASE: `file://${w.remotes}/`, ...extra };
  const runner: Runner = {
    run: (argv, opts) => {
      w.gitEnvs.push({ ...opts.env });
      return nodeRunner.run(argv, opts);
    },
  };
  const ctx = {
    erisDir: REPO,
    env,
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
    format: "text" as const,
  };
  let rc: number;
  try {
    rc = await runOrgSkills(["install", ...flags], ctx as never, { cwd, runner, now: () => new Date("2026-11-13T00:00:00Z") });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  expect(stdout + stderr).not.toContain(B64);
  return { rc, stdout, stderr };
}

const target = (p: string): string => resolve(dirname(p), readlinkSync(p));
const checkout = (w: World, org: string) => join(w.home, ".eris", "skills", org);

describe("eris org-skills install", () => {
  // admits: boundary-io: an org with a floor and Linear overrides must still install; a client that cannot decode that policy stops the install for every member.
  it("installs for an org whose policy holds a floor and a Linear project override", async () => {
    const w = await world();
    liveBundle = { ...BUNDLE, mandated: { gates: { "plan-review": "on" } }, overrides: { "linear:project:11111111-2222-4333-8444-555555555555": { mode: "complete", loops: { fix: "# Fix\n" } } } } as unknown as GatesOrgBundle;
    try {
      const r = await install(w, w.a);
      expect([r.rc, r.stderr]).toEqual([0, ""]);
      expect(r.stdout).toStartWith(`${ORG_A}\tsibylline-labs/harness@`);
    } finally {
      liveBundle = BUNDLE;
    }
  });

  // admits: the default repo not being installed, or a link class (skills twice, agents, rules, playbooks, opencode) missing; a file tree no type sees.
  it("links a blank skills_repo's default template into home, with the user's own git", async () => {
    const w = await world();
    const r = await install(w, w.a);
    expect(r.rc).toBe(0);
    expect(r.stdout).toStartWith(`${ORG_A}\tsibylline-labs/harness@`);
    const co = checkout(w, ORG_A);
    expect(target(join(w.home, ".agents", "skills", "calm"))).toBe(join(co, "skills", "calm"));
    expect(target(join(w.home, ".claude", "skills", "calm"))).toBe(join(co, "skills", "calm"));
    expect(target(join(w.home, ".claude", "agents", "impl.md"))).toBe(join(co, "agents", "impl.md"));
    expect(target(join(w.home, ".claude", "rules", "careful.md"))).toBe(join(co, "rules", "careful.md"));
    expect(target(join(w.home, ".claude", "rule-playbooks", "careful.md"))).toBe(join(co, "rules", "playbooks", "careful.md"));
    expect(target(join(w.home, ".config", "opencode", "agents", "impl.md"))).toBe(join(co, "opencode", "agents", "impl.md"));
    expect(existsSync(join(w.home, ".config", "opencode", "skills"))).toBe(false);
    expect(JSON.parse(readFileSync(join(w.home, ".eris", "skills", "links.json"), "utf8")).org).toBe(ORG_A);
    for (const env of w.gitEnvs) expect(Object.values(env).join(" ")).not.toContain(B64);
    // A rerun changes nothing.
    const again = await install(w, w.a);
    expect(again.rc).toBe(0);
    expect(again.stdout).not.toMatch(/ (linked|replaced|moved-aside|removed) /);
  });

  // admits: a second org silently re-pointing a home bound to the first; the binding is on-disk state plus a server answer.
  it("refuses another org on a bound home, and installs it with --project or --switch-global", async () => {
    const w = await world();
    expect((await install(w, w.a)).rc).toBe(0);
    const calm = join(w.home, ".claude", "skills", "calm");

    const refused = await install(w, w.b);
    expect(refused.rc).not.toBe(0);
    expect(refused.stderr).toContain("org-skills-bound-elsewhere");
    expect(refused.stderr).toContain("--project");
    expect(refused.stderr).toContain("--switch-global");
    expect(target(calm)).toBe(join(checkout(w, ORG_A), "skills", "calm"));

    const project = await install(w, w.b, "--project");
    expect(project.rc).toBe(0);
    expect(target(join(w.b, ".claude", "skills", "calm"))).toBe(join(checkout(w, ORG_B), "skills", "calm"));
    expect(git(w.b, "status", "--porcelain")).toBe("");
    expect(target(calm)).toBe(join(checkout(w, ORG_A), "skills", "calm"));

    const switched = await install(w, w.b, "--switch-global");
    expect(switched.rc).toBe(0);
    expect(switched.stdout).toStartWith(`${ORG_B}\tacme/private-harness@`);
    expect(target(calm)).toBe(join(checkout(w, ORG_B), "skills", "calm"));
    expect(JSON.parse(readFileSync(join(w.home, ".eris", "skills", "links.json"), "utf8")).org).toBe(ORG_B);
  });

  // admits: a user's own file at a link target being destroyed; ownership of a path is runtime state.
  it("moves an occupied target aside and records it", async () => {
    const w = await world();
    mkdirSync(join(w.home, ".claude", "rules"), { recursive: true });
    writeFileSync(join(w.home, ".claude", "rules", "careful.md"), "mine\n");
    const r = await install(w, w.a);
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain(`moved-aside ${join(w.home, ".claude", "rules", "careful.md")}`);
    const binding = JSON.parse(readFileSync(join(w.home, ".eris", "skills", "links.json"), "utf8"));
    const aside = binding.backups[join(w.home, ".claude", "rules", "careful.md")];
    expect(readFileSync(aside, "utf8")).toBe("mine\n");
  });

  // admits: a tree breaking a kind contract being linked into every session.
  it("refuses a repo that fails the skill-kind lint, linking nothing", async () => {
    const w = await world({ a: { ...GOOD, "skills/bad/SKILL.md": "---\nname: bad\nkind: bogus\n---\n" } });
    const r = await install(w, w.a);
    expect(r.rc).not.toBe(0);
    expect(r.stderr).toContain("org-skills-lint-failed");
    expect(r.stderr).toContain("bad: kind-unknown");
    expect(lstatSync(join(w.home, ".claude", "skills", "calm"), { throwIfNoEntry: false })).toBeUndefined();
  });

  // admits: an unreadable settings call falling back to the default repo (fail closed).
  it("refuses when the settings cannot be read, cloning nothing", async () => {
    const w = await world();
    w.settingsDown.on = true;
    const r = await install(w, w.a);
    expect(r.rc).not.toBe(0);
    expect(existsSync(checkout(w, ORG_A))).toBe(false);
  });

  // admits: an install refusing to name which root it would link when both flags are passed.
  it("refuses --project with --switch-global", async () => {
    const w = await world();
    const r = await install(w, w.a, "--project", "--switch-global");
    expect(r.rc).not.toBe(0);
    expect(r.stderr).toContain("org-skills-flags-exclusive");
    expect(existsSync(checkout(w, ORG_A))).toBe(false);
  });
  // admits: a dotfiles repo at $HOME letting --project re-point the home's links past the home binding's org check.
  it("refuses --project when the repository is the home", async () => {
    const w = await world();
    expect((await install(w, w.a)).rc).toBe(0);
    git(w.home, "init", "-q");
    writeFileSync(join(w.home, "eris.yaml"), `service: dotfiles\nrepo:\n  org: ${ORG_B}\n`);
    const r = await install(w, w.home, "--project");
    expect(r.rc).not.toBe(0);
    expect(r.stderr).toContain("org-skills-project-is-home");
    expect(target(join(w.home, ".claude", "skills", "calm"))).toBe(join(checkout(w, ORG_A), "skills", "calm"));
  });

  // admits: an env-sourced eris bearer reaching git's environment, where a credential helper or hook could read it.
  it("never hands git an eris bearer from the environment", async () => {
    const w = await world();
    const r = await installWith(w, w.a, { ERIS_YAKS_TOKEN: bearer(ORG_A), ERIS_YAKS_URL: w.reg.url, ERIS_MANDATE: "handle", ERIS_BUS_LEASE: "lease", ERIS_GATES_APPROVAL: "approval", GH_TOKEN: "kept-for-git" });
    expect(r.rc).toBe(0);
    expect(w.gitEnvs.length).toBeGreaterThan(0);
    for (const env of w.gitEnvs) {
      expect([env.ERIS_YAKS_TOKEN, env.ERIS_MANDATE, env.ERIS_BUS_LEASE, env.ERIS_GATES_APPROVAL]).toEqual([undefined, undefined, undefined, undefined]);
      expect(env.GH_TOKEN).toBe("kept-for-git");
    }
  });

  // admits: a user's own file staying in backups after a switch to an org that no longer links that target.
  it("puts a moved-aside file back when a later install stops linking its target", async () => {
    const w = await world({ b: { "skills/calm/SKILL.md": GOOD["skills/calm/SKILL.md"]! } });
    mkdirSync(join(w.home, ".claude", "rules"), { recursive: true });
    writeFileSync(join(w.home, ".claude", "rules", "careful.md"), "mine\n");
    expect((await install(w, w.a)).rc).toBe(0);
    const switched = await install(w, w.b, "--switch-global");
    expect(switched.rc).toBe(0);
    const rule = join(w.home, ".claude", "rules", "careful.md");
    expect(lstatSync(rule).isSymbolicLink()).toBe(false);
    expect(readFileSync(rule, "utf8")).toBe("mine\n");
  });

  // admits: a failure after links are made leaving them half-applied; the journal is runtime state.
  it("undoes every link when the binding cannot be recorded", async () => {
    const w = await world();
    mkdirSync(join(w.home, ".claude", "rules"), { recursive: true });
    writeFileSync(join(w.home, ".claude", "rules", "careful.md"), "mine\n");
    // The binding write stages links.json.<pid>.tmp; a directory there fails only that write, after the links.
    mkdirSync(join(w.home, ".eris", "skills", `links.json.${process.pid}.tmp`), { recursive: true });
    const r = await install(w, w.a);
    expect(r.rc).not.toBe(0);
    expect(r.stderr).toContain("every link was undone");
    expect(lstatSync(join(w.home, ".claude", "skills", "calm"), { throwIfNoEntry: false })).toBeUndefined();
    expect(readFileSync(join(w.home, ".claude", "rules", "careful.md"), "utf8")).toBe("mine\n");
  });
});
