/**
 * `eris gates init`: the scaffold it writes into a customer repo, the refusals, and the
 * ruleset call. Real git repos under os.tmpdir (git is the substrate); `gh` is a stub script on an
 * explicitly pinned PATH that logs its argv (and any `--input -` body) and answers from env.
 */

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import { CliExit, nodeRunner, type Runner } from "../src/cli/gateway";
import { runGatesInit } from "../plugins/gates/init";
import { validateSurfacesYaml } from "eris/gates-contract";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZ3K7Q9V5R8T2W4X6Y0A1B2C";
const OTHER = "01HZ3K7Q9V5R8T2W4X6Y0A1B2D";
const TOKEN = (org: string) => `sib_${org}_${"a".repeat(43)}`;
const ORIGIN = "git@github.com:acme/shop.git";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "eris-gates-init-")));
  dirs.push(d);
  return d;
}

function put(dir: string, name: string, text: string): void {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), text);
}

function shop(files: Record<string, string> = {}, origin: string | null = ORIGIN): string {
  const d = tmp();
  execFileSync("git", ["-C", d, "init", "-q", "-b", "main"]);
  if (origin !== null) execFileSync("git", ["-C", d, "remote", "add", "origin", origin]);
  for (const [name, text] of Object.entries(files)) put(d, name, text);
  return d;
}

/** A `gh` that logs `<argv tab-joined>` then `BODY <line>` per stdin line, and answers a POST or a list from env. */
const GH_STUB = `#!/bin/sh
line=""
for a in "$@"; do line="$line$a	"; done
printf '%s\\n' "$line" >> "$GH_STUB_LOG"
case " $* " in
  *" --input "*) while IFS= read -r l || [ -n "$l" ]; do printf 'BODY %s\\n' "$l" >> "$GH_STUB_LOG"; done ;;
esac
if [ -n "$GH_STUB_FAIL" ]; then printf '%s\\n' "$GH_STUB_FAIL" >&2; exit 1; fi
case " $* " in
  *" --method POST "*) printf '{"id":1,"name":"gates"}\\n' ;;
  *) printf '%s\\n' "$GH_STUB_LIST" ;;
esac
`;

function realGit(): string {
  return execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
}

interface Stub {
  readonly bin: string;
  readonly log: string;
}

/** A bin dir holding only the `gh` stub and a link to the real git: the PATH the verb runs under. */
function stub(): Stub {
  const root = tmp();
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), GH_STUB);
  chmodSync(join(bin, "gh"), 0o755);
  symlinkSync(realGit(), join(bin, "git"));
  return { bin, log: join(root, "gh.log") };
}

interface Opts {
  readonly list?: string;
  readonly fail?: string;
  /** The org of the signed-in bearer, or none. */
  readonly login?: string | null;
  readonly cwd?: string;
  readonly runner?: Runner;
  readonly confirm?: (question: string) => Promise<boolean>;
}

async function init(d: string, args: string[], s: Stub, o: Opts = {}) {
  let stdout = "";
  let stderr = "";
  const login = o.login === undefined ? ORG : o.login;
  const ctx = {
    erisDir: REPO,
    env: {
      PATH: `${s.bin}:/usr/bin:/bin`,
      HOME: join(dirname(s.bin), "home"),
      GIT_CONFIG_NOSYSTEM: "1",
      GH_STUB_LOG: s.log,
      GH_STUB_LIST: o.list ?? "[]",
      ...(o.fail !== undefined ? { GH_STUB_FAIL: o.fail } : {}),
      ...(login !== null ? { ERIS_YAKS_TOKEN: TOKEN(login), ERIS_YAKS_URL: "http://127.0.0.1:9" } : {}),
    },
    stdout: { write: (t: string) => ((stdout += t), true) },
    stderr: { write: (t: string) => ((stderr += t), true) },
    format: "text" as const,
  };
  let rc: number;
  try {
    rc = await runGatesInit(args, ctx, { cwd: o.cwd ?? d, runner: o.runner, confirm: o.confirm });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr, lines: stdout.split("\n").filter((l) => l !== "") };
}

const ghCalls = (s: Stub): string[] => (existsSync(s.log) ? readFileSync(s.log, "utf8").split("\n").filter((l) => l !== "") : []);
const posts = (s: Stub) => ghCalls(s).filter((l) => l.includes("--method\tPOST"));
const read = (d: string, name: string) => readFileSync(join(d, name), "utf8");

const FILES = ["eris.yaml", ".claude/surfaces.yml", ".github/workflows/gates.yml"] as const;

describe("eris gates init: the scaffold", () => {
  // admits: the three files a customer repo needs are what `gates-action` and `gate ci` read; a wrong key or
  // an unpinned checkout silently breaks the required check, and no type sees the YAML text.
  it("writes repo.org, a surfaces.yml that validates, and the gates workflow into a fresh repo", async () => {
    const d = shop();
    const r = await init(d, ["--org", ORG], stub());
    expect(r.rc).toBe(0);
    expect(r.lines).toEqual(FILES.map((f) => `wrote\t${f}`));
    expect(read(d, "eris.yaml")).toBe(`repo:\n  org: ${ORG}\n`);
    const surfaces = validateSurfacesYaml(read(d, ".claude/surfaces.yml"));
    expect(surfaces.ok).toBe(true);
    const wf = parse(read(d, ".github/workflows/gates.yml")) as Record<string, any>;
    expect(wf.name).toBe("gates");
    expect(wf.on.pull_request.types).toEqual(["opened", "synchronize", "reopened", "edited", "ready_for_review"]);
    expect(wf.permissions).toEqual({ contents: "read", "pull-requests": "read" });
    const job = wf.jobs.gates;
    expect(job.env).toEqual({ GH_TOKEN: "${{ github.token }}" });
    expect(job["runs-on"]).toBe("ubuntu-latest");
    expect(job.steps[0].uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(job.steps[0].with).toEqual({ "fetch-depth": 0 });
    expect(job.steps[1]).toEqual({ uses: "sibylline-labs/gates-action@v1", with: { token: "${{ secrets.GATES_TOKEN }}" } });
    expect(read(d, ".github/workflows/gates.yml")).toMatch(/actions\/checkout@[0-9a-f]{40} # v\d/);
  });

  // admits: a second run must change nothing (idempotence), including when the org now
  // comes from the sign-in instead of --org; a rewrite would churn every customer's git status.
  it("a second run prints unchanged for every file and leaves the bytes alone", async () => {
    const d = shop();
    const s = stub();
    await init(d, ["--org", ORG], s);
    const before = FILES.map((f) => read(d, f));
    const again = await init(d, [], s);
    expect(again.rc).toBe(0);
    expect(again.lines).toEqual(FILES.map((f) => `unchanged\t${f}`));
    expect(FILES.map((f) => read(d, f))).toEqual(before);
  });

  // admits: an operator who edited a scaffolded file (a real surface in surfaces.yml) must not lose it on a
  // re-run; printing 'unchanged' would hide that the template was not applied.
  it("keeps a file that differs from the template and says so", async () => {
    const d = shop({ ".claude/surfaces.yml": "surfaces:\n  auth:\n    paths: [\"src/auth/**\"]\n" });
    const r = await init(d, ["--org", ORG], stub());
    expect(r.lines).toEqual(["wrote\teris.yaml", "kept\t.claude/surfaces.yml", "wrote\t.github/workflows/gates.yml"]);
    expect(read(d, ".claude/surfaces.yml")).toBe("surfaces:\n  auth:\n    paths: [\"src/auth/**\"]\n");
  });

  // admits: eris.yaml is hand-authored; losing its comments, long lines or mode on the org edit would be a
  // silent regression in the repo's config plane, and only the file's bytes show it.
  it("adds repo.org to an existing eris.yaml keeping its comments, long lines and mode", async () => {
    const long = `  description: ${"a long hand-written line that a default 80 column fold would rewrite ".repeat(3).trim()}`;
    const text = `# top comment\nrepo:\n  github: acme/shop # inline comment\n${long}\nkeys: {}\n`;
    const d = shop({ "eris.yaml": text });
    chmodSync(join(d, "eris.yaml"), 0o640);
    const r = await init(d, ["--org", ORG], stub());
    expect(r.lines[0]).toBe("wrote\teris.yaml");
    const after = read(d, "eris.yaml");
    for (const kept of ["# top comment", "github: acme/shop # inline comment", long, "keys: {}"]) expect(after).toContain(kept);
    expect((parse(after) as any).repo).toMatchObject({ github: "acme/shop", org: ORG });
    expect(statSync(join(d, "eris.yaml")).mode & 0o777).toBe(0o640);
  });
});

describe("eris gates init: the org", () => {
  // admits: pointing a repo at a different org than the one it already names would silently re-route its
  // policy and tokens; the refusal must come before any file is written.
  it("refuses a different existing org with gates-init-org-conflict and writes nothing", async () => {
    const text = `repo:\n  org: ${OTHER}\n`;
    const d = shop({ "eris.yaml": text });
    const r = await init(d, ["--org", ORG], stub());
    expect(r.rc).toBe(3);
    expect(r.stderr).toContain("slug: gates-init-org-conflict");
    expect(r.stdout).toBe("");
    expect(read(d, "eris.yaml")).toBe(text);
    expect(existsSync(join(d, ".claude"))).toBe(false);
    expect(existsSync(join(d, ".github"))).toBe(false);
    const same = await init(d, ["--org", OTHER], stub());
    expect(same.lines).toEqual(["unchanged\teris.yaml", "wrote\t.claude/surfaces.yml", "wrote\t.github/workflows/gates.yml"]);
  });

  // admits: with no --org the verb must take the signed-in org (its default), and with neither it
  // must refuse rather than write a guess; an invalid --org must not reach eris.yaml.
  it.each<{ name: string; args: string[]; login: string | null; rc: number; slug: string }>([
    { name: "no --org, signed in: the bearer's org", args: [], login: ORG, rc: 0, slug: "" },
    { name: "no --org, not signed in", args: [], login: null, rc: 3, slug: "gates-init-org-unknown" },
    { name: "--org that is not an org id (the OrgId flag decode)", args: ["--org", "acme"], login: ORG, rc: 2, slug: "gates-init-usage" },
  ])("$name", async ({ args, login, rc, slug }) => {
    const d = shop();
    const r = await init(d, args, stub(), { login });
    expect(r.rc).toBe(rc);
    if (rc === 0) {
      expect(read(d, "eris.yaml")).toBe(`repo:\n  org: ${ORG}\n`);
    } else {
      expect(r.stderr).toContain(`slug: ${slug}`);
      expect(r.stdout).toBe("");
      expect(existsSync(join(d, "eris.yaml"))).toBe(false);
    }
  });

  // admits: a re-run on a machine with no sign-in (a CI shell) must not demand --org for a repo that already
  // names its org; without the fallback the second run of the scaffold fails where the first succeeded.
  it("with no sign-in, the org eris.yaml already names stands in", async () => {
    const d = shop({ "eris.yaml": `repo:\n  org: ${ORG}\n` });
    const r = await init(d, [], stub(), { login: null });
    expect(r.rc).toBe(0);
    expect(r.lines[0]).toBe("unchanged\teris.yaml");
  });

  // admits: an eris.yaml the verb cannot edit safely must be refused, not rewritten from scratch.
  it("refuses an eris.yaml that is not a mapping with gates-init-eris-yaml-invalid", async () => {
    const d = shop({ "eris.yaml": "- not\n- a mapping\n" });
    const r = await init(d, ["--org", ORG], stub());
    expect(r.rc).toBe(3);
    expect(r.stderr).toContain("slug: gates-init-eris-yaml-invalid");
    expect(read(d, "eris.yaml")).toBe("- not\n- a mapping\n");
  });

  // admits: the scaffold is per repo; run outside a checkout it must refuse rather than write into the cwd.
  it("refuses outside a git checkout with gates-init-not-a-repo", async () => {
    const d = tmp();
    const r = await init(d, ["--org", ORG], stub());
    expect(r.rc).toBe(3);
    expect(r.stderr).toContain("slug: gates-init-not-a-repo");
    expect(existsSync(join(d, "eris.yaml"))).toBe(false);
  });
});

describe("eris gates init --dry-run", () => {
  // admits: a dry run that writes, or that calls gh with a mutation, is worse than no dry run.
  it("prints would-write for everything and changes nothing, not even on gh", async () => {
    const d = shop();
    const s = stub();
    const r = await init(d, ["--org", ORG, "--dry-run", "--apply-ruleset"], s);
    expect(r.rc).toBe(0);
    expect(r.lines).toEqual([...FILES.map((f) => `would-write\t${f}`), "would-write\truleset gates"]);
    for (const f of FILES) expect(existsSync(join(d, f))).toBe(false);
    expect(ghCalls(s)).toHaveLength(1);
    expect(posts(s)).toEqual([]);
  });
});

describe("eris gates init --apply-ruleset", () => {
  // admits: the ruleset is what makes `gates` required; a body that GitHub accepts but that names the wrong
  // check, branch or enforcement leaves the repo unprotected with a green run, and only the POSTed body shows it.
  it("lists, then POSTs one ruleset requiring the gates check on the default branch", async () => {
    const d = shop();
    const s = stub();
    const r = await init(d, ["--org", ORG, "--apply-ruleset"], s, { list: '[{"id":3,"name":"unlock"}]' });
    expect(r.rc).toBe(0);
    expect(r.lines.at(-1)).toBe("wrote\truleset gates");
    const calls = ghCalls(s);
    expect(calls.filter((l) => !l.startsWith("BODY"))).toEqual([
      "api\trepos/acme/shop/rulesets?per_page=100\t",
      "api\t--method\tPOST\trepos/acme/shop/rulesets\t--input\t-\t",
    ]);
    expect(posts(s)).toHaveLength(1);
    const body = JSON.parse(calls.find((l) => l.startsWith("BODY "))!.slice(5));
    expect(body).toEqual({
      name: "gates",
      target: "branch",
      enforcement: "active",
      conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
      rules: [{ type: "required_status_checks", parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: "gates" }] } }],
    });
  });

  // admits: a re-run must not create a second `gates` ruleset (GitHub allows duplicates by name).
  it("does not POST when a ruleset named gates already exists", async () => {
    const d = shop();
    const s = stub();
    const r = await init(d, ["--org", ORG, "--apply-ruleset"], s, { list: '[{"id":7,"name":"gates"}]' });
    expect(r.lines.at(-1)).toBe("unchanged\truleset gates");
    expect(ghCalls(s)).toHaveLength(1);
    expect(posts(s)).toEqual([]);
  });

  // admits: gh missing a scope or an origin that is not GitHub must stop the run with a named slug before any
  // file is written, never a half-scaffolded repo reported as success.
  it.each([
    { name: "gh refuses the call", origin: ORIGIN, fail: "HTTP 403: Must have admin rights to Repository." },
    { name: "origin is not a GitHub remote", origin: "/srv/git/shop.git", fail: undefined },
  ])("$name: gates-init-ruleset-failed, nothing written", async ({ origin, fail }) => {
    const d = shop({}, origin);
    const r = await init(d, ["--org", ORG, "--apply-ruleset"], stub(), fail === undefined ? {} : { fail });
    expect(r.rc).toBe(3);
    expect(r.stderr).toContain("slug: gates-init-ruleset-failed");
    expect(r.stdout).toBe("");
    for (const f of FILES) expect(existsSync(join(d, f))).toBe(false);
  });
});

/** A `linear-local-coding-worker` on the verb's PATH, and a runner that answers the two `eris workbench` calls. */
function withWorker(s: Stub, registered: boolean, setupCode = 0) {
  writeFileSync(join(s.bin, "linear-local-coding-worker"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(s.bin, "linear-local-coding-worker"), 0o755);
  const calls: string[] = [];
  const buf = (t: string) => Buffer.from(t);
  const runner: Runner = {
    async run(argv, opts) {
      if (!argv.includes("workbench")) return nodeRunner.run(argv, opts);
      const verb = argv.slice(argv.indexOf("workbench") + 1).join(" ");
      calls.push(verb);
      if (verb.startsWith("status")) return { kind: "ok", code: 0, stdout: buf(JSON.stringify({ targets: ["tpm", "loop", "review"].map((r) => ({ name: `eris-${r}`, state: registered ? "registered" : "absent" })) })), stderr: buf("") } as never;
      if (setupCode === 0) return { kind: "ok", code: 0, stdout: buf("added\teris-tpm\nadded\teris-loop\nadded\teris-review\n"), stderr: buf("") } as never;
      return { kind: "exit", code: setupCode, stdout: buf(""), stderr: buf("ERROR no coding agent to run on") } as never;
    },
  };
  return { runner, calls };
}

describe("eris gates init: the workbench offer", () => {
  // admits: the offer is the whole feature; a wrong worker probe or a skipped confirm either never offers
  // setup or rewrites the worker's settings unasked, and only a run with a worker on PATH shows which.
  it("asks once when the worker is installed and runs 'workbench setup' on a yes", async () => {
    const s = stub();
    const w = withWorker(s, false);
    const asked: string[] = [];
    const r = await init(shop(), ["--org", ORG], s, { runner: w.runner, confirm: async (q) => (asked.push(q), true) });
    expect(r.rc).toBe(0);
    expect(asked).toHaveLength(1);
    expect(w.calls).toEqual(["status --output json", "setup --yes"]);
    expect(r.lines.slice(-3)).toEqual(["added\teris-tpm", "added\teris-loop", "added\teris-review"]);
  });

  // admits: a declined or unanswerable question must leave the worker alone and still say how to opt in later.
  it("changes nothing on a no, or with no terminal, and prints the hint on stderr", async () => {
    const s = stub();
    const w = withWorker(s, false);
    const no = await init(shop(), ["--org", ORG], s, { runner: w.runner, confirm: async () => false });
    expect(w.calls).toEqual(["status --output json"]);
    expect(no.stderr).toContain("eris workbench setup");
    expect(no.lines).toHaveLength(3);
  });

  // admits: re-running init in an onboarded repo must stay quiet, or every run nags.
  it("stays silent when every agent is already registered, and under --no-workbench", async () => {
    const s = stub();
    const done = withWorker(s, true);
    const a = await init(shop(), ["--org", ORG], s, { runner: done.runner, confirm: async () => { throw new Error("asked"); } });
    expect(a.stderr).toBe("");
    const skipped = withWorker(s, false);
    await init(shop(), ["--org", ORG, "--no-workbench"], s, { runner: skipped.runner });
    expect(skipped.calls).toEqual([]);
  });

  // admits: a failed setup must not turn a written scaffold into a failed init.
  it("reports a failed setup as a warning and still exits 0", async () => {
    const s = stub();
    const w = withWorker(s, false, 3);
    const r = await init(shop(), ["--org", ORG], s, { runner: w.runner, confirm: async () => true });
    expect(r.rc).toBe(0);
    expect(r.stderr).toContain("WARN the workbench setup did not finish");
    expect(r.stderr).toContain("no coding agent");
  });
});
