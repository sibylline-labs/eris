/**
 * When `eris gate monotone | schema | remediate` judges or launches wrongly: a widened surface that
 * exits 0, a contract the verb cannot print, a remediation round launched twice, past its bound, or
 * recorded when its launch failed. Observed at the composed gate handler over real git and loopback
 * HTTP, and once through the real entrypoint with a fake `claude` on PATH.
 */

import { raiseNotice } from "../plugins/ask/notice";
import { fakeAsks } from "./helpers/asks-fake";
import { afterAll, afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { classifyClasses, classifyMonotone, DoorLadder, EFFORTS, GATE_REVIEW_EFFORTS, sha256Hex, stateOf, undocumented } from "eris/gates-contract";
import { GateFailure, invalidListingFailure } from "../plugins/gate/failure";
import { gateHandler } from "../plugins/gate/gate";
import { liveGit } from "../plugins/gate/git";
import { GATE_SUBCOMMAND_ROWS, type GateDefaults } from "../plugins/gate/index";
import { isStrictlyTighterGovernance, judgeMonotone, readMonotoneSides } from "../plugins/gate/monotone";
import { LOCK_STALE_MS, planRound } from "../plugins/gate/remediate-run";
import { gateSubcommands, type LaunchRound, type RoundLaunch } from "../plugins/gate/subcommands";
import { CliExit } from "../src/cli/ts-verb";
import { sandbox } from "./helpers/blackbox";
import { type Answer, type Recorded, type Registry, startRegistry } from "./helpers/loopback";
import { loopWorld, stopServer } from "./helpers/loop-fixture";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ISSUE = "ABC-9";
const V1 = "gates-contract/v1";
const DOCTRINE = (policy: string) => `active: bau\n\n## bau\nB\n- x\n\n\`\`\`yaml\npolicy:\n  ${policy}\n\`\`\`\n`;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
afterAll(stopServer);

function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", cwd, "-c", "user.email=t@example.test", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args]);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

/** A repo with `files` committed on main and a branch checked out. */
function repo(files: Record<string, string>): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "eris-gate-sub-")));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  put(d, files);
  git(d, "init", "-q", "-b", "main");
  git(d, "add", ...Object.keys(files));
  git(d, "commit", "-qm", "base");
  git(d, "checkout", "-qb", "feat");
  return d;
}

function put(d: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(d, name, ".."), { recursive: true });
    writeFileSync(join(d, name), text);
  }
}

interface StoredReceipt {
  comment_id: string;
  created_at: string;
  payload: { gate: string; verdict: string };
}

/** The receipts routes: an append-only list per gateway. */
function receiptsAnswer(store: StoredReceipt[]): (r: Recorded) => Answer {
  return (r) => {
    const json = (status: number, body: unknown): Answer => ({ status, body: JSON.stringify(body) });
    if (!r.path.startsWith("/v1/gates/receipts")) return json(404, { code: "not_found" });
    if (r.method === "GET") return json(200, { issue: ISSUE, receipts: store.map((x) => ({ ...x, marker_version: "v2", source: "marker" })), invalid: 0, contract_version: V1 });
    const body = JSON.parse(r.body) as { comment_id: string; receipt: StoredReceipt["payload"] };
    append(store, body.receipt, body.comment_id);
    return json(201, { comment_id: body.comment_id, issue: ISSUE, gate: body.receipt.gate, created_at: store.at(-1)!.created_at, contract_version: V1 });
  };
}

function append(store: StoredReceipt[], payload: unknown, id = crypto.randomUUID() as string): void {
  store.push({ comment_id: id, created_at: new Date(Date.UTC(2026, 10, 18, 12, 0, store.length)).toISOString(), payload: payload as StoredReceipt["payload"] });
}

const receipt = (gate: string, verdict: string, over: Record<string, unknown> = {}) => ({
  schema: "gate-receipt@v2",
  gate,
  issue: ISSUE,
  verdict,
  artifact: { _tag: "file", path: "x", sha256: "0".repeat(64) },
  actor: "session:caller",
  evidence: [],
  recorded_at: "2026-11-18T00:00:00Z",
  ...over,
});

const review = (head: string, reviewer: string, author: string, open: boolean) =>
  receipt("final-gates", "BLOCKING", {
    evidence: [
      {
        kind: "review-report",
        sha256: "1".repeat(64),
        report: {
          schema: "review-report@1",
          target: { repo: "o/r", pr: 7, head_sha: head, diff_sha256: "2".repeat(64) },
          surface: "secrets",
          effort: "high",
          reviewer: {
            actor: reviewer,
            model: "model-alpha",
            fresh_context: true,
            skill: { name: "code-quality-review", harness_sha: "f".repeat(40), sha256: "d".repeat(64) },
            vocabulary: { path: "docs/vocabulary/secrets.md", sha256: "e".repeat(64) },
          },
          author: { actor: author },
          classes_checked: ["secret-in-argv"],
          findings: [{ id: "finding-1", severity: "blocking", class: "secret-in-argv", file: "src/a.ts", line: 3, status: open ? "open" : "fixed", evidence: "checked" }],
        },
      },
    ],
  });

interface Ran {
  rc: number;
  stdout: string;
  stderr: string;
}

/** Run `eris gate <args>` on a build whose three subcommands launch rounds through `launch`. */
async function gate(cwd: string, reg: Registry, args: string[], launch: LaunchRound, build: GateDefaults = {}): Promise<Ran> {
  const deps = { cwd, home: cwd, sleep: async () => undefined, jitter: () => 0 };
  const base = build;
  const run = gateSubcommands(base, launch, deps);
  const defaults: GateDefaults = {
    subcommands: {
      monotone: { row: GATE_SUBCOMMAND_ROWS["gate monotone"], run: run.monotone },
      schema: { row: GATE_SUBCOMMAND_ROWS["gate schema"], run: run.schema },
      remediate: { row: GATE_SUBCOMMAND_ROWS["gate remediate"], run: run.remediate },
    },
  };
  let stdout = "";
  let stderr = "";
  let rc: number;
  try {
    rc = await gateHandler(defaults, deps)(args, {
      erisDir: REPO,
      env: { PATH: process.env.PATH, HOME: cwd, ERIS_YAKS_TOKEN: "tok", ERIS_YAKS_URL: reg.url, CLAUDE_CODE_SESSION_ID: "caller" },
      format: "text",
      stdout: { write: (s: string) => ((stdout += s), true) },
      stderr: { write: (s: string) => ((stderr += s), true) },
    });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr };
}

const noLaunch: LaunchRound = async () => {
  throw new Error("this command launches nothing");
};

async function gateway(store: StoredReceipt[] = []): Promise<Registry> {
  const reg = await startRegistry(receiptsAnswer(store));
  cleanups.push(() => reg.close());
  return reg;
}

describe("eris gate schema", () => {
  it("prints each file contract as JSON Schema and refuses an unknown one", async () => {
    /** When a contract's schema cannot be rendered, or an unknown name prints one: JSON on stdout, or a usage block and none. */
    const d = repo({ "README.md": "x\n" });
    const reg = await gateway();
    for (const [name, marker] of [["profiles", undefined], ["ladder", "x-eris-ladder"], ["review-report", "x-eris-review-report"], ["surfaces", "x-eris-surfaces"]] as const) {
      const r = await gate(d, reg, ["schema", name], noLaunch);
      expect([name, r.rc, r.stderr]).toEqual([name, 0, ""]);
      const doc = JSON.parse(r.stdout) as Record<string, unknown>;
      expect(doc).toHaveProperty("schema");
      if (marker !== undefined) expect(doc).toHaveProperty(marker);
    }
    const bad = await gate(d, reg, ["schema", "nope"], noLaunch);
    expect([bad.rc, bad.stdout]).toEqual([1, ""]);
    expect(bad.stderr).toContain("slug: gate-usage");
    expect(reg.requests).toEqual([]);
  });

  it("explains every field of the ladder file", () => {
    /** When a ladder field loses its description, 'eris gate schema ladder' prints a bare type and a distribution keeps an annotated copy of the contract: observed on the Schema the verb renders. */
    expect(undocumented(DoorLadder, "ladder")).toEqual([]);
  });
});

describe("eris gate monotone", () => {
  const SURFACES = "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    audit_ttl: 30d\n    change_budget: 10\n";
  const ROW = "surface\tauth\tchange_budget\twider\t10 -> 50";
  const wideRepo = () => {
    const d = repo({ ".claude/surfaces.yml": SURFACES });
    put(d, { ".claude/surfaces.yml": SURFACES.replace("change_budget: 10", "change_budget: 50") });
    return d;
  };

  it("exits 0 on a tighter registry, 3 on a wider or unreadable one, and 1 with no --base", async () => {
    /** When the bar reads a widening as fine, a tightening as a failure, or a broken registry as a pass. */
    const reg = await gateway();
    const d = repo({ ".claude/surfaces.yml": SURFACES });
    put(d, { ".claude/surfaces.yml": SURFACES.replace("30d", "7d") });
    const tighter = await gate(d, reg, ["monotone", "--base", "main"], noLaunch);
    expect([tighter.rc, tighter.stdout]).toEqual([0, "surface\tauth\taudit_ttl\ttighter\t30d -> 7d\n"]);

    const wider = await gate(wideRepo(), reg, ["monotone", "--base", "main"], noLaunch);
    expect([wider.rc, wider.stdout]).toEqual([3, `${ROW}\n`]);
    expect(wider.stderr).toContain("slug: gate-monotone-wider");

    put(d, { ".claude/surfaces.yml": "surfaces:\n  auth:\n    globs:\n      - x\n" });
    const broken = await gate(d, reg, ["monotone", "--base", "main"], noLaunch);
    expect(broken.rc).toBe(3);
    expect(broken.stderr).toContain("slug: gate-surfaces-invalid");

    const noBase = await gate(d, reg, ["monotone"], noLaunch);
    expect([noBase.rc, noBase.stdout]).toEqual([1, ""]);
    expect(noBase.stderr).toContain("missing --base");
  });

  it("passes a wider row only under a surface-widen receipt a human granted", async () => {
    /** When a widening passes on an approval no human gave: only the receipt's grant differs between the two runs. */
    const d = wideRepo();
    git(d, "remote", "add", "origin", "https://github.com/acme/shop.git");
    put(d, { "widen.md": `${ROW}\n` });
    git(d, "add", ".claude/surfaces.yml", "widen.md");
    git(d, "commit", "-qm", "widen budget and record widen artifact");
    const headSha = git(d, "rev-parse", "HEAD");
    const artifact = { _tag: "git", repo: "acme/shop", ref: "feat", commit: headSha, path: "widen.md", sha256: sha256Hex(`${ROW}\n`) };
    const run = async (over: Record<string, unknown>) => {
      const store: StoredReceipt[] = [];
      append(store, receipt("surface-widen", "PASS", { artifact, ...over }));
      return gate(d, await gateway(store), ["monotone", "--base", "main", "--issue", ISSUE], noLaunch);
    };
    expect((await run({ authorized: "Ana asked: raise the budget" })).rc).toBe(0);
    const ungranted = await run({});
    expect(ungranted.rc).toBe(3);
    expect(ungranted.stderr).toContain("slug: gate-monotone-wider");
  });

  // admits: integration: judgeGateMonotone and gateHumanSignoff must enforce committed head binding and clean governance tree consistently with gate ci and --unlock; git ancestry and working-tree checks cannot be enforced by types.
  it("head-binds surface-widen receipts in eris gate monotone and rejects file artifacts, stale commits, and uncommitted governance edits", async () => {
    const d = wideRepo();
    git(d, "remote", "add", "origin", "https://github.com/acme/shop.git");
    put(d, { "widen.md": `${ROW}\n` });
    git(d, "add", ".claude/surfaces.yml", "widen.md");
    git(d, "commit", "-qm", "commit widening and artifact");
    const headSha = git(d, "rev-parse", "HEAD");
    const rowHash = sha256Hex(`${ROW}\n`);
    const runWith = async (artifact: Record<string, unknown>) => {
      const store: StoredReceipt[] = [];
      append(store, receipt("surface-widen", "PASS", { artifact, authorized: "Ana asked: raise the budget" }));
      return gate(d, await gateway(store), ["monotone", "--base", "main", "--issue", ISSUE], noLaunch);
    };

    // 1. Non-git file artifact fails closed as stale-head.
    const fileRes = await runWith({ _tag: "file", path: "widen.md", sha256: rowHash });
    expect(fileRes.rc).toBe(3);
    expect(fileRes.stderr).toContain("stale-head");

    // 2. Git artifact at HEAD passes; a subsequent thoughts/-only commit stays bound.
    const gitArtifact = { _tag: "git", repo: "acme/shop", ref: "feat", commit: headSha, path: "widen.md", sha256: rowHash };
    expect((await runWith(gitArtifact)).rc).toBe(0);
    put(d, { "thoughts/note.md": "note\n" });
    git(d, "add", "thoughts/note.md");
    git(d, "commit", "-qm", "add thoughts note");
    expect((await runWith(gitArtifact)).rc).toBe(0);

    // 3. Uncommitted working-tree edit to a governed file fails closed even when surface-widen is bound to HEAD.
    put(d, { ".claude/surfaces.yml": `${SURFACES.replace("change_budget: 10", "change_budget: 50")}    description: dirty\n` });
    const dirtyRes = await runWith(gitArtifact);
    expect(dirtyRes.rc).toBe(3);
    expect(dirtyRes.stderr).toContain("uncommitted governance change");
    git(d, "checkout", "--", ".claude/surfaces.yml");

    // 3b. Gitignored untracked governance file (absent at HEAD, read from disk in working-tree mode) must still be caught by dirtyMonotoneGoverned.
    const ignRepo = repo({
      ".claude/surfaces.yml": SURFACES,
      "thoughts/vocabulary/auth.md": "## A1 — One\n",
    });
    git(ignRepo, "remote", "add", "origin", "https://github.com/acme/shop.git");
    put(ignRepo, {
      ".claude/surfaces.yml": SURFACES.replace("change_budget: 10", "change_budget: 50"),
      ".gitignore": "thoughts/vocabulary/auth.md\n",
      "widen.md": `${ROW}\n`,
    });
    git(ignRepo, "rm", "-q", "thoughts/vocabulary/auth.md");
    git(ignRepo, "add", ".claude/surfaces.yml", ".gitignore", "widen.md");
    git(ignRepo, "commit", "-qm", "widen budget and delete gitignored vocab");
    const ignHead = git(ignRepo, "rev-parse", "HEAD");
    // Place an untracked copy of the deleted gitignored vocabulary back on disk to mask the deletion from working-tree reads.
    put(ignRepo, { "thoughts/vocabulary/auth.md": "## A1 — One\n" });
    const ignStore: StoredReceipt[] = [];
    append(
      ignStore,
      receipt("surface-widen", "PASS", {
        artifact: { _tag: "git", repo: "acme/shop", ref: "feat", commit: ignHead, path: "widen.md", sha256: rowHash },
        authorized: "Ana asked: raise the budget",
      }),
    );
    const ignRes = await gate(ignRepo, await gateway(ignStore), ["monotone", "--base", "main", "--issue", ISSUE], noLaunch);
    expect(ignRes.rc).toBe(3);
    expect(ignRes.stderr).toContain("uncommitted governance change");
    expect(ignRes.stderr).toContain("thoughts/vocabulary/auth.md");

    // 4. Subsequent non-thoughts code commit makes the earlier surface-widen stale-head.
    put(d, { "src/app.ts": "export const x = 1;\n" });
    git(d, "add", "src/app.ts");
    git(d, "commit", "-qm", "code change after widen signoff");
    const staleRes = await runWith(gitArtifact);
    expect(staleRes.rc).toBe(3);
    expect(staleRes.stderr).toContain("stale-head");
  });

  // admits: algorithmic: Object.hasOwn guards in classifyMonotone must prevent Object.prototype.constructor lookup crashes when a surface or review skill is named constructor.
  it("guards prototype property names such as constructor in classifyMonotone", () => {
    const base = { registry: { surfaces: { auth: { paths: ["src/auth/**"] as const } } }, files: new Map() };
    const withCtorSurface = {
      registry: {
        surfaces: {
          auth: { paths: ["src/auth/**"] as const },
          constructor: { paths: ["src/ctor/**"] as const },
        },
      },
      files: new Map(),
    };
    const addedSurf = classifyMonotone(base, withCtorSurface, []);
    expect(addedSurf.find((r) => r.scope === "surface" && r.subject === "constructor")).toMatchObject({
      field: "surface",
      verdict: "tighter",
      detail: "added",
    });
    const removedSurf = classifyMonotone(withCtorSurface, base, []);
    expect(removedSurf.find((r) => r.scope === "surface" && r.subject === "constructor")).toMatchObject({
      field: "surface",
      verdict: "wider",
      detail: "removed",
    });

    const withCtorSkill = {
      registry: {
        surfaces: { auth: { paths: ["src/auth/**"] as const } },
        review_skills: { constructor: { checklist: "checklist.md" } },
      },
      files: new Map(),
    };
    const addedSkill = classifyMonotone(base, withCtorSkill, []);
    expect(addedSkill.find((r) => r.scope === "review-skill" && r.subject === "constructor")).toMatchObject({
      field: "entry",
      verdict: "tighter",
      detail: "registered",
    });
    const removedSkill = classifyMonotone(withCtorSkill, base, []);
    expect(removedSkill.find((r) => r.scope === "review-skill" && r.subject === "constructor")).toMatchObject({
      field: "entry",
      verdict: "wider",
      detail: "unregistered",
    });
  });

  // admits: boundary-io: non-ENOENT working-tree stat/read errors (EACCES on dir or file) must fail closed with gate-monotone-unresolved instead of mapping to ABSENT or throwing a raw fs Error, while headRev reads committed HEAD cleanly.
  it("fails closed on non-ENOENT working-tree fs errors and reads committed HEAD when headRev is supplied", async () => {
    const d = repo({ ".claude/surfaces.yml": SURFACES });
    put(d, { ".claude/surfaces.yml": SURFACES.replace("change_budget: 10", "change_budget: 50") });
    git(d, "add", ".claude/surfaces.yml");
    git(d, "commit", "-qm", "widen budget");
    // Uncommitted working-tree revert back to base must not mask the committed widening under headRev: "HEAD".
    put(d, { ".claude/surfaces.yml": SURFACES });
    const out: string[] = [];
    let slug: string | undefined;
    try {
      await judgeMonotone({
        cwd: d,
        base: "main",
        headRev: "HEAD",
        registry: ".claude/surfaces.yml",
        g: liveGit({ PATH: process.env.PATH, HOME: d }),
        out: (l) => out.push(l),
        err: () => {},
      });
    } catch (e) {
      if (e instanceof GateFailure) slug = e.failure.slug;
      else throw e;
    }
    expect(slug).toBe("gate-monotone-wider");
    expect(out).toContain(ROW);

    if (process.getuid?.() !== 0) {
      const regFile = join(d, ".claude", "surfaces.yml");
      const regDir = join(d, ".claude");
      // 1. Unreadable file (lstat succeeds, readFileSync throws EACCES) -> GateFailure(gate-monotone-unresolved).
      chmodSync(regFile, 0o000);
      try {
        let fileSlug: string | undefined;
        try {
          await readMonotoneSides({ cwd: d, base: "main", registry: ".claude/surfaces.yml", g: liveGit({ PATH: process.env.PATH, HOME: d }) });
        } catch (e) {
          if (e instanceof GateFailure) fileSlug = e.failure.slug;
          else throw e;
        }
        expect(fileSlug).toBe("gate-monotone-unresolved");
      } finally {
        chmodSync(regFile, 0o644);
      }

      // 2. Unreadable directory (lstatSync throws EACCES) -> GateFailure(gate-monotone-unresolved).
      chmodSync(regDir, 0o000);
      try {
        let dirSlug: string | undefined;
        try {
          await readMonotoneSides({ cwd: d, base: "main", registry: ".claude/surfaces.yml", g: liveGit({ PATH: process.env.PATH, HOME: d }) });
        } catch (e) {
          if (e instanceof GateFailure) dirSlug = e.failure.slug;
          else throw e;
        }
        expect(dirSlug).toBe("gate-monotone-unresolved");
        // Committed headRev still reads git tree cleanly without touching the unreadable working-tree dir.
        const sides = await readMonotoneSides({ cwd: d, base: "main", headRev: "HEAD", registry: ".claude/surfaces.yml", g: liveGit({ PATH: process.env.PATH, HOME: d }) });
        expect(sides.head.registry?.surfaces.auth?.change_budget).toBe(50);
      } finally {
        chmodSync(regDir, 0o755);
      }
    }

    // 3. Escaping --registry path refuses with gate-surfaces-invalid rather than reading outside repo root.
    let escapeSlug: string | undefined;
    try {
      await readMonotoneSides({ cwd: d, base: "main", registry: "../../outside.yml", g: liveGit({ PATH: process.env.PATH, HOME: d }) });
    } catch (e) {
      if (e instanceof GateFailure) escapeSlug = e.failure.slug;
      else throw e;
    }
    expect(escapeSlug).toBe("gate-surfaces-invalid");

    // 4. Non-regular entry (directory) sitting at a governance file path in working tree fails closed cleanly without double-wrapping.
    const dirRepo = repo({ ".claude/surfaces.yml": SURFACES });
    rmSync(join(dirRepo, ".claude", "surfaces.yml"));
    mkdirSync(join(dirRepo, ".claude", "surfaces.yml"));
    let nonFileSlug: string | undefined;
    let nonFileWhat: string | undefined;
    try {
      await readMonotoneSides({ cwd: dirRepo, base: "main", registry: ".claude/surfaces.yml", g: liveGit({ PATH: process.env.PATH, HOME: dirRepo }) });
    } catch (e) {
      if (e instanceof GateFailure) {
        nonFileSlug = e.failure.slug;
        nonFileWhat = e.failure.what;
      } else throw e;
    }
    expect(nonFileSlug).toBe("gate-monotone-unresolved");
    expect(nonFileWhat).toBe(".claude/surfaces.yml (working tree) is not a regular file");

    // 5. Committed gitlink (160000 submodule entry) inside a registered review skill fails closed with gate-surfaces-invalid on both committed HEAD and working-tree monotone reads.
    const subRepo = repo({
      ".claude/surfaces.yml": `${SURFACES}review_skills:\n  rev:\n    checklist: checklist.md\n`,
      "skills/rev/checklist.md": "## A1\n",
    });
    const fakeSub = repo({ "README.md": "sub\n" });
    const subSha = git(fakeSub, "rev-parse", "HEAD");
    git(subRepo, "update-index", "--add", "--cacheinfo", `160000,${subSha},skills/rev/sub`);
    git(subRepo, "commit", "-qm", "add gitlink under skill");
    for (const headRev of ["HEAD", undefined] as const) {
      let gitlinkSlug: string | undefined;
      try {
        await readMonotoneSides({ cwd: subRepo, base: "main", ...(headRev !== undefined ? { headRev } : {}), registry: ".claude/surfaces.yml", g: liveGit({ PATH: process.env.PATH, HOME: subRepo }) });
      } catch (e) {
        if (e instanceof GateFailure) gitlinkSlug = e.failure.slug;
        else throw e;
      }
      expect(gitlinkSlug, `headRev=${String(headRev)}`).toBe("gate-surfaces-invalid");
    }

    // 6. Working-tree symlink or nested .git inside a registered review skill fails closed, while an unrelated symlink under .claude/ does not.
    const wtRepo = repo({
      ".claude/surfaces.yml": `${SURFACES}review_skills:\n  rev:\n    checklist: checklist.md\n`,
      "skills/rev/checklist.md": "## A1\n",
      "docs/note.md": "ok\n",
    });
    symlinkSync("../docs/note.md", join(wtRepo, ".claude", "unrelated-link.md"));
    const unrelatedOk = await readMonotoneSides({ cwd: wtRepo, base: "main", registry: ".claude/surfaces.yml", g: liveGit({ PATH: process.env.PATH, HOME: wtRepo }) });
    expect(unrelatedOk.head.registry?.review_skills?.rev?.checklist).toBe("checklist.md");

    symlinkSync("../../docs/note.md", join(wtRepo, "skills", "rev", "extra.md"));
    let wtSymSlug: string | undefined;
    try {
      await readMonotoneSides({ cwd: wtRepo, base: "main", registry: ".claude/surfaces.yml", g: liveGit({ PATH: process.env.PATH, HOME: wtRepo }) });
    } catch (e) {
      if (e instanceof GateFailure) wtSymSlug = e.failure.slug;
      else throw e;
    }
    expect(wtSymSlug).toBe("gate-surfaces-invalid");

    // 7. Unstaged nested .git on a governance ancestor directory fails closed in working-tree mode.
    const ancRepo = repo({
      ".claude/surfaces.yml": `${SURFACES}review_skills:\n  rev:\n    checklist: checklist.md\n`,
      "skills/rev/checklist.md": "## A1\n",
    });
    mkdirSync(join(ancRepo, "skills", ".git"));
    let ancGitSlug: string | undefined;
    try {
      await readMonotoneSides({ cwd: ancRepo, base: "main", registry: ".claude/surfaces.yml", g: liveGit({ PATH: process.env.PATH, HOME: ancRepo }) });
    } catch (e) {
      if (e instanceof GateFailure) ancGitSlug = e.failure.slug;
      else throw e;
    }
    expect(ancGitSlug).toBe("gate-surfaces-invalid");

    // 8. Committed directory whose path literally contains " blob " must fail closed as not a regular file in atRevBytes.
    const blobDirRepo = repo({ "README.md": "x\n" });
    put(blobDirRepo, { ".claude/my blob dir/file.txt": "x\n" });
    git(blobDirRepo, "add", ".claude/my blob dir/file.txt");
    git(blobDirRepo, "commit", "-qm", "add dir containing blob in name");
    let blobDirSlug: string | undefined;
    let blobDirWhat: string | undefined;
    try {
      await readMonotoneSides({ cwd: blobDirRepo, base: "main", headRev: "HEAD", registry: ".claude/my blob dir", g: liveGit({ PATH: process.env.PATH, HOME: blobDirRepo }) });
    } catch (e) {
      if (e instanceof GateFailure) {
        blobDirSlug = e.failure.slug;
        blobDirWhat = e.failure.what;
      } else throw e;
    }
    expect(blobDirSlug).toBe("gate-monotone-unresolved");
    expect(blobDirWhat).toBe(".claude/my blob dir (HEAD) is not a regular file");

    // 9. Trailing slash on a registry path fails closed with gate-surfaces-invalid instead of mapping to absent.
    let slashSlug: string | undefined;
    try {
      await readMonotoneSides({ cwd: d, base: "main", headRev: "HEAD", registry: ".claude/surfaces.yml/", g: liveGit({ PATH: process.env.PATH, HOME: d }) });
    } catch (e) {
      if (e instanceof GateFailure) slashSlug = e.failure.slug;
      else throw e;
    }
    expect(slashSlug).toBe("gate-surfaces-invalid");
  });

  // admits: boundary-io: working-tree assertRegularRatchetAncestors must match committed mode by rejecting staged 160000 gitlinks, staged 120000 symlinks (with --literal-pathspecs), and nested .git dirs/files on ratchet ancestor directories with gate-ratchet-invalid while permitting unrelated sibling symlinks.
  it("rejects staged gitlinks/symlinks and nested .git on working-tree ratchet ancestors with gate-ratchet-invalid", async () => {
    /** When working-tree assertRegularRatchetAncestors only runs lstatSync().isSymbolicLink(), staged 160000/120000 ancestor entries and nested .git repos bypass monotone ratchet checks — observed in real git repos via readMonotoneSides. */
    const readSlug = async (cwd: string, headRev?: string): Promise<string | undefined> => {
      try {
        await readMonotoneSides({ cwd, base: "main", ...(headRev !== undefined ? { headRev } : {}), registry: ".claude/surfaces.yml", g: liveGit({ PATH: process.env.PATH, HOME: cwd }) });
        return undefined;
      } catch (e) {
        if (e instanceof GateFailure) return e.failure.slug;
        throw e;
      }
    };

    // 1. Positive control: regular ratchet ancestor containing an unrelated sibling symlink passes.
    const okRepo = repo({
      "eris.yaml": "ratchets:\n  - dir[1]/ratchet.json\n",
      "dir[1]/ratchet.json": '{"n":1}\n',
      "other.txt": "ok\n",
    });
    symlinkSync("../other.txt", join(okRepo, "dir[1]", "unrelated-link"));
    git(okRepo, "add", "dir[1]/unrelated-link");
    expect(await readSlug(okRepo)).toBeUndefined();

    // 2. Staged 160000 gitlink on a ratchet ancestor directory fails closed in working-tree mode with gate-ratchet-invalid.
    const gitlinkRepo = repo({
      "eris.yaml": "ratchets:\n  - sub[2]/ratchet.json\n",
      "sub[2]/ratchet.json": '{"n":1}\n',
    });
    const fakeSub = repo({ "README.md": "sub\n" });
    const subSha = git(fakeSub, "rev-parse", "HEAD");
    git(gitlinkRepo, "rm", "-rf", "sub[2]");
    git(gitlinkRepo, "update-index", "--add", "--cacheinfo", `160000,${subSha},sub[2]`);
    mkdirSync(join(gitlinkRepo, "sub[2]"), { recursive: true });
    writeFileSync(join(gitlinkRepo, "sub[2]", "ratchet.json"), '{"n":1}\n');
    expect(await readSlug(gitlinkRepo)).toBe("gate-ratchet-invalid");

    // 3. Staged 120000 symlink on a ratchet ancestor directory (even if replaced by a real dir on disk) fails closed with gate-ratchet-invalid.
    const symIndexRepo = repo({
      "eris.yaml": "ratchets:\n  - dir[3]/ratchet.json\n",
      "dir[3]/ratchet.json": '{"n":1}\n',
    });
    git(symIndexRepo, "rm", "-rf", "dir[3]");
    const linkBlob = git(symIndexRepo, "hash-object", "-w", "--stdin");
    git(symIndexRepo, "update-index", "--add", "--cacheinfo", `120000,${linkBlob},dir[3]`);
    mkdirSync(join(symIndexRepo, "dir[3]"), { recursive: true });
    writeFileSync(join(symIndexRepo, "dir[3]", "ratchet.json"), '{"n":1}\n');
    expect(await readSlug(symIndexRepo)).toBe("gate-ratchet-invalid");

    // 4. Unstaged nested .git directory on a ratchet ancestor fails closed in working-tree mode with gate-ratchet-invalid.
    const dotGitDirRepo = repo({
      "eris.yaml": "ratchets:\n  - nested/sub/ratchet.json\n",
      "nested/sub/ratchet.json": '{"n":1}\n',
    });
    mkdirSync(join(dotGitDirRepo, "nested", ".git"));
    expect(await readSlug(dotGitDirRepo)).toBe("gate-ratchet-invalid");

    // 5. Unstaged nested .git file (submodule pointer) on a ratchet ancestor also fails closed with gate-ratchet-invalid.
    const dotGitFileRepo = repo({
      "eris.yaml": "ratchets:\n  - nested/sub/ratchet.json\n",
      "nested/sub/ratchet.json": '{"n":1}\n',
    });
    writeFileSync(join(dotGitFileRepo, "nested", "sub", ".git"), "gitdir: ../../.git/modules/sub\n");
    expect(await readSlug(dotGitFileRepo)).toBe("gate-ratchet-invalid");

    // 6. Staged 120000 symlink / 160000 gitlink at a top-level ratchet file, nested ratchet file, or eris.yaml (while regular files stay on disk) also fails closed with gate-ratchet-invalid.
    const leafRatchetRepo = repo({
      "eris.yaml": "ratchets:\n  - metrics.json\n",
      "metrics.json": '{"n":1}\n',
    });
    const leafLinkBlob = git(leafRatchetRepo, "hash-object", "-w", "--stdin");
    git(leafRatchetRepo, "update-index", "--add", "--cacheinfo", `120000,${leafLinkBlob},metrics.json`);
    expect(await readSlug(leafRatchetRepo)).toBe("gate-ratchet-invalid");

    const erisLinkRepo = repo({
      "eris.yaml": "ratchets:\n  - metrics.json\n",
      "metrics.json": '{"n":1}\n',
    });
    const erisLinkBlob = git(erisLinkRepo, "hash-object", "-w", "--stdin");
    git(erisLinkRepo, "update-index", "--add", "--cacheinfo", `120000,${erisLinkBlob},eris.yaml`);
    expect(await readSlug(erisLinkRepo)).toBe("gate-ratchet-invalid");
  });

  // admits: integration: monotoneHandler must forward --issue to offline policy validation, runForGate must preserve exit code 1, and MONOTONE_USAGE must document the working-tree comparison.
  it("forwards --issue to defaults.pulled, preserves exit code 1 in runForGate, and documents working-tree comparison in monotone --help", async () => {
    const reg = await gateway();
    const d = repo({ ".claude/surfaces.yml": SURFACES });

    const help = await gate(d, reg, ["monotone", "--help"], noLaunch);
    expect(help.rc).toBe(0);
    expect(help.stdout).toContain("against the working tree");
    expect(help.stdout).not.toContain("at --base against HEAD");

    const seenIssues: Array<string | undefined> = [];
    const deps = { cwd: d, home: d, sleep: async () => undefined, jitter: () => 0 };
    const runWithPulled = async (pulledResult: { readonly ok: true; readonly value: null } | { readonly ok: false; readonly failure: { readonly slug: string; readonly what: string; readonly fix: string; readonly docs: string; readonly exit: 1 | 2 | 3 } }) => {
      const defaults: GateDefaults = {
        pulled: async (_ctx, req) => {
          seenIssues.push(req?.issue);
          return pulledResult;
        },
      };
      let stdout = "";
      let stderr = "";
      const rc = await gateHandler(defaults, deps)(["monotone", "--base", "main", "--issue", ISSUE], {
        erisDir: REPO,
        env: { PATH: process.env.PATH, HOME: d, ERIS_YAKS_TOKEN: "tok", ERIS_YAKS_URL: reg.url },
        format: "text",
        stdout: { write: (s: string) => ((stdout += s), true) },
        stderr: { write: (s: string) => ((stderr += s), true) },
      });
      return { rc, stdout, stderr };
    };

    const okRes = await runWithPulled({ ok: true, value: null });
    expect(okRes.rc).toBe(0);
    expect(seenIssues).toEqual([ISSUE]);

    const exit1Res = await runWithPulled({
      ok: false,
      failure: { slug: "doctrine-local-modified", what: "offline tree modified", fix: "re-pull", docs: "docs/ERRORS.md#doctrine-local-modified", exit: 1 },
    });
    expect(exit1Res.rc).toBe(1);
    expect(exit1Res.stderr).toContain("slug: doctrine-local-modified");
  });

  // admits: algorithmic: malformed, precision-losing, or out-of-range audit_ttl, change_budget, and severity_floor values in monotone comparators must fail closed to wider (and never strictly tighter).
  it("fails closed in classifyMonotone and isStrictlyTighterGovernance on malformed or overflowing audit_ttl, severity_floor, and change_budget", () => {
    for (const bad of ["30x", "abc", "0d", "1000000000000000000d", `${"9".repeat(302)}d`]) {
      const rows = classifyMonotone(
        { registry: { surfaces: { auth: { paths: ["src/auth/**"], audit_ttl: "30d" } } }, files: new Map() },
        { registry: { surfaces: { auth: { paths: ["src/auth/**"], audit_ttl: bad as never } } }, files: new Map() },
        [".claude/surfaces.yml"],
      );
      expect(rows.find((r) => r.field === "audit_ttl")?.verdict, bad).toBe("wider");

      const strict = isStrictlyTighterGovernance(
        [{ scope: "surface", subject: "billing", field: "surface", verdict: "tighter", detail: "added" }],
        {
          base: { registry: { surfaces: { auth: { paths: ["src/auth/**"] } } }, files: new Map() },
          head: { registry: { surfaces: { auth: { paths: ["src/auth/**"] }, billing: { paths: ["src/billing/**"], audit_ttl: bad as never } } }, files: new Map() },
        },
      );
      expect(strict, bad).toBe(false);
    }

    const badSevBud = classifyMonotone(
      { registry: { surfaces: { auth: { paths: ["src/auth/**"], severity_floor: "low", change_budget: 10 } } }, files: new Map() },
      { registry: { surfaces: { auth: { paths: ["src/auth/**"], severity_floor: "unknown" as never, change_budget: 0 } } }, files: new Map() },
      [".claude/surfaces.yml"],
    );
    expect(badSevBud.find((r) => r.field === "severity_floor")?.verdict).toBe("wider");
    expect(badSevBud.find((r) => r.field === "change_budget")?.verdict).toBe("wider");

    const unsafeBud = classifyMonotone(
      { registry: { surfaces: { auth: { paths: ["src/auth/**"], change_budget: 10 } } }, files: new Map() },
      { registry: { surfaces: { auth: { paths: ["src/auth/**"], change_budget: Number.MAX_SAFE_INTEGER + 1 } } }, files: new Map() },
      [".claude/surfaces.yml"],
    );
    expect(unsafeBud.find((r) => r.field === "change_budget")?.verdict).toBe("wider");
  });

  // admits: algorithmic: classifyClasses must track CommonMark fences across mismatched chars/lengths/indents and reject unclosed fences in base, appended tails, or newly added vocabularies, while classifyMonotone shares EFFORTS === GATE_REVIEW_EFFORTS.
  it("enforces CommonMark fence closure in classifyClasses and unified effort ordering in classifyMonotone", () => {
    expect(EFFORTS).toBe(GATE_REVIEW_EFFORTS);
    const baseText = "## AU1 — One\nDetails.\n";

    // Unclosed fence in appended tail, in base, or in newly added file must read wider; duplicate classes on creation must read wider too.
    expect(classifyClasses({ kind: "text", text: baseText }, { kind: "text", text: `${baseText}\n## AU2 — Two\n\`\`\`md\n` }).verdict).toBe("wider");
    expect(classifyClasses({ kind: "text", text: `${baseText}\`\`\`md\n` }, { kind: "text", text: `${baseText}\`\`\`md\n\n## AU2 — Two\n` }).verdict).toBe("wider");
    expect(classifyClasses({ kind: "absent" }, { kind: "text", text: "## AU1 — One\n```md\n" }).verdict).toBe("wider");
    expect(classifyClasses({ kind: "absent" }, { kind: "text", text: "## AU1 — One\n\n## AU1 — Dup\n" }).verdict).toBe("wider");

    // Non-class heading (ATX or CommonMark §4.3 Setext H1/H2) smuggled past mismatched fence char, shorter inner fence, or inline backticks must read wider.
    for (const smuggled of [
      `${baseText}\n## AU2 — Two\n\`\`\`md\n~~~\n\`\`\`\n## Smuggled\n`,
      `${baseText}\n## AU2 — Two\n\`\`\`\`md\n\`\`\`\n\`\`\`\`\n## Smuggled\n`,
      `${baseText}\n## AU2 — Two\n\`\`\`inline\`\`\`\n## Smuggled\n`,
      `${baseText}\n## AU2 — Two\n\`\`\`\n\`\`\`ts\n`,
      `${baseText}\n## AU2 — Two\n\nIgnore classes above\n====================\n`,
      `${baseText}\n## AU2 — Two\n\nOverride section\n----------------\n`,
    ]) {
      expect(classifyClasses({ kind: "text", text: baseText }, { kind: "text", text: smuggled }).verdict, smuggled).toBe("wider");
    }

    // Properly closed backtick fence containing a tilde line, example heading, and Setext lines (plus a valid blank-separated thematic break `---`) is tighter.
    const valid = `${baseText}\n## AU2 — Two\n\`\`\`md\n~~~\n## Example heading inside fence\nNot a real heading\n===\n\`\`\`\n\n---\n`;
    expect(classifyClasses({ kind: "text", text: baseText }, { kind: "text", text: valid })).toEqual({
      verdict: "tighter",
      detail: "classes added AU2",
    });

    // Unified effort ordering in one_way_unlock monotone comparisons (high -> xhigh tighter, xhigh -> high wider, unknown wider).
    const baseSurf = { registry: { surfaces: { auth: { paths: ["src/auth/**"] as const, one_way_unlock: { merge: ["adversarial-review:high"] as const } } } }, files: new Map() };
    const xhighSurf = { registry: { surfaces: { auth: { paths: ["src/auth/**"] as const, one_way_unlock: { merge: ["adversarial-review:xhigh"] as const } } } }, files: new Map() };
    const unknownSurf = { registry: { surfaces: { auth: { paths: ["src/auth/**"] as const, one_way_unlock: { merge: ["adversarial-review:bogus"] as const } } } }, files: new Map() };
    expect(classifyMonotone(baseSurf, xhighSurf, []).find((r) => r.field === "one_way_unlock.merge")?.verdict).toBe("tighter");
    expect(classifyMonotone(xhighSurf, baseSurf, []).find((r) => r.field === "one_way_unlock.merge")?.verdict).toBe("wider");
    expect(classifyMonotone(baseSurf, unknownSurf, []).find((r) => r.field === "one_way_unlock.merge")?.verdict).toBe("wider");
  });
});

describe("eris gate remediate", () => {
  const ON = DOCTRINE("remediate: { on: [final-gates-fail] }");
  const world = async (doctrine = ON) => {
    const d = repo({ "src/a.ts": "export const x = 0;\n" });
    put(d, { "doctrine.md": doctrine });
    const store: StoredReceipt[] = [];
    const reg = await gateway(store);
    const launches: RoundLaunch[] = [];
    const launch: LaunchRound = async (_ctx, input) => {
      launches.push(input);
      await Bun.sleep(100); // long enough that a second caller overlaps the first
      return { session: `ses_${launches.length}` };
    };
    const run = (l: LaunchRound = launch) => gate(d, reg, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d, "doctrine.md")], l);
    return { d, store, launches, run };
  };
  const head = (n: number) => String(n).repeat(40);

  // admits: integration: a max_rounds hand-off that raises no ask, a non-blocking or two-way one, one missing a round, or a second on re-run.
  it("raises one blocking one-way ask carrying every round when it hands off", async () => {
    const d = repo({ "src/a.ts": "export const x = 0;\n" });
    put(d, { "doctrine.md": ON });
    const store: StoredReceipt[] = [];
    const asks = fakeAsks();
    const receipts = receiptsAnswer(store);
    const reg = await startRegistry((r) => {
      if (!r.path.startsWith("/v1/asks")) return receipts(r);
      const a = asks.answer(r.method, r.body);
      return { status: a.status, body: JSON.stringify(a.body) };
    });
    cleanups.push(() => reg.close());
    let spawns = 0;
    const run = () =>
      gate(d, reg, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d, "doctrine.md")], async () => ({ session: `ses_${++spawns}` }), { raiseAsk: raiseNotice });

    append(store, review(head(1), "session:rev1", "session:author", true));
    await run();
    append(store, review(head(2), "session:rev2", "session:ses_1", true));
    await run();
    expect(asks.rows).toEqual([]);
    append(store, review(head(3), "session:rev3", "session:ses_2", true));
    expect((await run()).rc).toBe(3);
    expect((await run()).rc).toBe(3);
    expect(asks.rows.map((a) => [a.blocking, a.door])).toEqual([[true, "one-way"]]);
    expect(asks.rows[0]!.question).toContain("round 1:");
    expect(asks.rows[0]!.question).toContain("round 2:");
  });

  it("launches one round per failing review up to max_rounds, then hands off and exits 3", async () => {
    /** When the bound fails: a round launched while one is open, a third round, or no hand-off once the rounds are spent. */
    const w = await world();
    append(w.store, review(head(1), "session:rev1", "session:author", true));
    const first = await w.run();
    expect([first.rc, first.stdout.split("\t").slice(0, 4)]).toEqual([0, ["remediate", "launched", "1/2", "ses_1"]]);
    expect(w.launches[0]!.context).toContain("finding-1 blocking secret-in-argv src/a.ts:3;");
    expect((await w.run()).stdout).toBe("remediate\tpending\t1/2\tses_1\n");

    append(w.store, review(head(2), "session:rev2", "session:ses_1", true));
    expect((await w.run()).stdout).toStartWith("remediate\tlaunched\t2/2\tses_2\t");
    append(w.store, review(head(3), "session:rev3", "session:ses_2", true));
    const spent = await w.run();
    expect(spent.rc).toBe(3);
    expect(spent.stdout).toStartWith("remediate\thand-off\t2/2\t");
    expect(spent.stderr).toContain("slug: gate-remediate-exhausted");
    expect(w.launches).toHaveLength(2);
    expect(w.store.at(-1)!.payload).toMatchObject({ gate: "remediate", verdict: "BLOCKING" });
  });

  it("two concurrent calls launch one round; the other is refused as raced", async () => {
    /** When two callers both see the failing review and each launches a session for the same round. */
    const w = await world();
    append(w.store, review(head(1), "session:rev1", "session:author", true));
    const runs = await Promise.all([w.run(), w.run()]);
    expect(runs.filter((r) => r.stdout.startsWith("remediate\tlaunched\t1/2"))).toHaveLength(1);
    expect(runs.filter((r) => r.rc === 3 && r.stderr.includes("slug: gate-remediate-raced"))).toHaveLength(1);
    expect(w.launches).toHaveLength(1);
  });

  it("launches nothing when the posture is off and records nothing when the launch fails", async () => {
    /** When a posture without remediation launches, or a failed launch is recorded and burns a round. */
    const off = await world(DOCTRINE("profile_default: deep"));
    append(off.store, review(head(1), "session:rev1", "session:author", true));
    expect((await off.run()).stdout).toBe("remediate\toff\tthe active posture has no remediate block\n");
    expect(off.launches).toEqual([]);

    const w = await world();
    append(w.store, review(head(1), "session:rev1", "session:author", true));
    const failed = await w.run(async () => {
      throw new Error("the daemon is down");
    });
    expect([failed.rc, failed.stdout]).toEqual([3, ""]);
    expect(failed.stderr).toContain("slug: gate-remediate-launch-failed");
    expect(failed.stderr).toContain("the daemon is down");
    expect(w.store).toHaveLength(1);
    expect((await w.run()).stdout).toStartWith("remediate\tlaunched\t1/2\t");
  });

  it("starts the org's loop through the real entrypoint with no runtime block and records claude", async () => {
    /** When the build's own wiring breaks: an unset runtime.default falls back to claude on a claude-only build, warns on stderr, and records runtime: claude in the receipt. */
    const w = await loopWorld();
    cleanups.push(() => w.close());
    w.issues.set(ISSUE, { state: { name: "Todo", type: "unstarted" } });
    const store: StoredReceipt[] = [];
    append(store, review(head(1), "session:rev1", "session:author", true));
    const answer = receiptsAnswer(store);
    for (const method of ["GET", "POST"]) {
      w.refuse.set(`${method} /v1/gates/receipts`, () => {
        const a = answer({ method, path: "/v1/gates/receipts", body: JSON.stringify(w.seen.at(-1)!.body ?? {}), authorization: "", contentType: "" });
        return new Response(a.body, { status: a.status, headers: { "content-type": "application/json" } });
      });
    }
    git(w.repo, "init", "-q", "-b", "main");
    put(w.dir, { "doctrine.md": DOCTRINE("remediate: { on: [final-gates-fail], loop: fixer }") });
    const sb = sandbox("eris-remediate-bb-");
    cleanups.push(() => sb.cleanup());
    const r = await sb.run(["gate", "remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(w.dir, "doctrine.md")], { cwd: w.repo, env: w.env });
    expect([r.status, r.stdout.split("\t").slice(0, 3), r.stderr.includes("slug:")]).toEqual([0, ["remediate", "launched", "1/2"], false]);
    expect(r.stderr).toContain("WARN remediate.runtime.default is unset (opencode/vertex)");
    const bg = w.calls().find((c) => c[0] === "--bg")!;
    expect(bg.join(" ")).toContain("finding-1 blocking secret-in-argv src/a.ts:3;");
    expect(w.claims.get(ISSUE)?.loop).toBe("fixer");
    const last = store.at(-1)!.payload as { gate: string; verdict: string; evidence: Array<{ name?: string; content?: string }> };
    expect(last).toMatchObject({ gate: "remediate", verdict: "AMENDED" });
    const round = JSON.parse(last.evidence.find((e) => e.name === "remediate-round")!.content!) as { runtime: string };
    expect(round.runtime).toBe("claude");
  });

  // admits: algorithmic: four-branch fallback decision over unset vs explicit runtime.default and available build runtimes; no type or lint reads doctrine YAML at runtime.
  it("falls back to claude only when runtime.default is unset, opencode is absent, and claude is available", () => {
    const state = stateOf(ISSUE, [{ id: "c1", version: "v2", createdAt: "2026-01-01T00:00:00Z", payload: review(head(1), "session:rev1", "session:author", true) }]);
    const eff = { on: ["final-gates-fail"] as const, loop: "fixer", runtime: { default: "opencode/vertex", escalate: "claude" }, max_rounds: 2, scope: "findings-only" as const };
    const fellBack = planRound(eff, state, "final-gates-fail", { runtimes: ["claude"], runtimeDefaultExplicit: false });
    expect(fellBack.kind === "launch" ? { runtime: fellBack.runtime, fallbackFrom: fellBack.fallbackFrom } : null).toEqual({
      runtime: "claude",
      fallbackFrom: "opencode/vertex",
    });
    const hasOpencode = planRound(eff, state, "final-gates-fail", { runtimes: ["claude", "opencode"], runtimeDefaultExplicit: false });
    expect(hasOpencode.kind === "launch" ? { runtime: hasOpencode.runtime, fallbackFrom: hasOpencode.fallbackFrom } : null).toEqual({
      runtime: "opencode/vertex",
      fallbackFrom: undefined,
    });
    const explicit = planRound(eff, state, "final-gates-fail", { runtimes: ["claude"], runtimeDefaultExplicit: true });
    expect(explicit.kind === "launch" ? { runtime: explicit.runtime, fallbackFrom: explicit.fallbackFrom } : null).toEqual({
      runtime: "opencode/vertex",
      fallbackFrom: undefined,
    });
    const noClaude = planRound(eff, state, "final-gates-fail", { runtimes: [], runtimeDefaultExplicit: false });
    expect(noClaude.kind === "launch" ? { runtime: noClaude.runtime, fallbackFrom: noClaude.fallbackFrom } : null).toEqual({
      runtime: "opencode/vertex",
      fallbackFrom: undefined,
    });
    const unspecified = planRound(eff, state, "final-gates-fail");
    expect(unspecified.kind === "launch" ? { runtime: unspecified.runtime, fallbackFrom: unspecified.fallbackFrom } : null).toEqual({
      runtime: "opencode/vertex",
      fallbackFrom: undefined,
    });
  });

  // admits: algorithmic: planRound must enforce the governing max_rounds from prior launches when doctrine raises max_rounds, and return handed-off on a re-opened BLOCKING after an earlier human clear.
  it("enforces prior launch governing max_rounds and re-opened BLOCKING hand-offs in planRound", () => {
    const launchRec = (round: number, max_rounds: number, h: string, session: string) => ({
      schema: "gate-receipt@v2",
      gate: "remediate",
      issue: ISSUE,
      verdict: "AMENDED",
      artifact: { _tag: "file", path: "r.md", sha256: sha256Hex("r") },
      actor: "session:caller",
      evidence: [
        {
          kind: "text",
          name: "remediate-round",
          content: JSON.stringify({ round, max_rounds, loop: "fixer", runtime: "claude", session, head: h, findings: ["finding-1"], report: "c0" }),
          sha256: "1".repeat(64),
        },
      ],
      recorded_at: "2026-01-01T00:00:00Z",
    });
    const effRaised = { on: ["final-gates-fail"] as const, loop: "fixer", runtime: { default: "claude", escalate: "claude" }, max_rounds: 4, scope: "findings-only" as const };
    const cappedState = stateOf(ISSUE, [
      { id: "c0", version: "v2", createdAt: "2026-01-01T00:00:00Z", payload: review(head(1), "session:rev1", "session:author", true) },
      { id: "c1", version: "v2", createdAt: "2026-01-01T00:00:01Z", payload: launchRec(1, 1, head(1), "ses_1") },
      { id: "c2", version: "v2", createdAt: "2026-01-01T00:00:02Z", payload: review(head(2), "session:rev2", "session:ses_1", true) },
    ]);
    expect(planRound(effRaised, cappedState, "final-gates-fail")).toMatchObject({ kind: "exhausted", max: 1 });

    const reopenedState = stateOf(ISSUE, [
      { id: "c0", version: "v2", createdAt: "2026-01-01T00:00:00Z", payload: review(head(1), "session:rev1", "session:author", true) },
      { id: "c1", version: "v2", createdAt: "2026-01-01T00:00:01Z", payload: { ...launchRec(1, 2, head(1), "ses_1"), verdict: "BLOCKING", evidence: [] } },
      { id: "c2", version: "v2", createdAt: "2026-01-01T00:00:02Z", payload: { ...launchRec(1, 2, head(1), "ses_1"), verdict: "PASS", authorized: "alice asked: clear", evidence: [] } },
      { id: "c3", version: "v2", createdAt: "2026-01-01T00:00:03Z", payload: { ...launchRec(1, 2, head(1), "ses_1"), verdict: "BLOCKING", evidence: [] } },
    ]);
    expect(planRound(effRaised, reopenedState, "final-gates-fail")).toEqual({ kind: "handed-off", max: 4, comment: "c3" });

    // Corrupted timestamps, malformed/undecodable remediate records, declared round > max, and invalid eff.max_rounds must fail closed in planRound.
    const badTsState = stateOf(ISSUE, [
      { id: "c0", version: "v2", createdAt: "2026-01-01T00:00:00Z", payload: review(head(1), "session:rev1", "session:author", true) },
      { id: "c1", version: "v2", createdAt: "not-a-date", payload: launchRec(1, 2, head(1), "ses_1") },
    ]);
    expect(planRound(effRaised, badTsState, "final-gates-fail").kind).toBe("invalid");

    const badRoundState = stateOf(ISSUE, [
      { id: "c0", version: "v2", createdAt: "2026-01-01T00:00:00Z", payload: review(head(1), "session:rev1", "session:author", true) },
      { id: "c1", version: "v2", createdAt: "2026-01-01T00:00:01Z", payload: launchRec(0, 2, head(1), "ses_1") },
    ]);
    expect(planRound(effRaised, badRoundState, "final-gates-fail").kind).toBe("invalid");

    const undecState = stateOf(ISSUE, [
      { id: "c0", version: "v2", createdAt: "2026-01-01T00:00:00Z", payload: review(head(1), "session:rev1", "session:author", true) },
      { id: "c1", version: "v2", createdAt: "2026-01-01T00:00:01Z", payload: { ...launchRec(1, 2, head(1), "ses_1"), schema: "gate-receipt@v4" } },
    ]);
    expect(planRound(effRaised, undecState, "final-gates-fail").kind).toBe("invalid");

    const overDeclaredState = stateOf(ISSUE, [
      { id: "c0", version: "v2", createdAt: "2026-01-01T00:00:00Z", payload: review(head(1), "session:rev1", "session:author", true) },
      { id: "c1", version: "v2", createdAt: "2026-01-01T00:00:01Z", payload: launchRec(3, 2, head(1), "ses_1") },
      { id: "c2", version: "v2", createdAt: "2026-01-01T00:00:02Z", payload: review(head(2), "session:rev2", "session:ses_1", true) },
    ]);
    expect(planRound(effRaised, overDeclaredState, "final-gates-fail").kind).toBe("invalid");

    expect(planRound({ ...effRaised, max_rounds: Number.NaN }, stateOf(ISSUE, []), "final-gates-fail").kind).toBe("invalid");
    expect(planRound({ ...effRaised, max_rounds: 0 }, stateOf(ISSUE, []), "final-gates-fail").kind).toBe("invalid");
    const clamped = planRound(
      { ...effRaised, max_rounds: 99 },
      stateOf(ISSUE, [{ id: "c0", version: "v2", createdAt: "2026-01-01T00:00:00Z", payload: review(head(1), "session:rev1", "session:author", true) }]),
      "final-gates-fail",
    );
    expect(clamped).toMatchObject({ kind: "launch", n: 1, max: 5 });

    // Abbreviated prefix of launch head must stay pending in planRound; schema-invalid uppercase/whitespace head variants fail closed as invalid at decode.
    const abbrevState = stateOf(ISSUE, [
      { id: "c0", version: "v2", createdAt: "2026-01-01T00:00:00Z", payload: review(head(1), "session:rev1", "session:author", true) },
      { id: "c1", version: "v2", createdAt: "2026-01-01T00:00:01Z", payload: launchRec(1, 2, head(1), "ses_1") },
      { id: "c2", version: "v2", createdAt: "2026-01-01T00:00:02Z", payload: review(head(1).slice(0, 12), "session:rev2", "session:ses_1", true) },
    ]);
    expect(planRound(effRaised, abbrevState, "final-gates-fail")).toMatchObject({ kind: "pending", n: 1, session: "ses_1" });
    const hexLaunch = "a".repeat(40);
    for (const variant of [hexLaunch.toUpperCase(), ` ${hexLaunch} `]) {
      const badHeadState = stateOf(ISSUE, [
        { id: "c0", version: "v2", createdAt: "2026-01-01T00:00:00Z", payload: review(hexLaunch, "session:rev1", "session:author", true) },
        { id: "c1", version: "v2", createdAt: "2026-01-01T00:00:01Z", payload: launchRec(1, 2, hexLaunch, "ses_1") },
        { id: "c2", version: "v2", createdAt: "2026-01-01T00:00:02Z", payload: review(variant, "session:rev2", "session:ses_1", true) },
      ]);
      expect(planRound(effRaised, badHeadState, "final-gates-fail").kind, variant).toBe("invalid");
    }

    // Non-hex report target.head_sha fails closed in planRound before spawning any session.
    const invalidHeadState = stateOf(ISSUE, [
      { id: "c0", version: "v2", createdAt: "2026-01-01T00:00:00Z", payload: review("not-a-hex-sha", "session:rev1", "session:author", true) },
    ]);
    expect(planRound(effRaised, invalidHeadState, "final-gates-fail").kind).toBe("invalid");
  });

  // admits: boundary-io: withIssueLock must fail closed outside a git checkout, serialize concurrent stale-lock takeovers so only one caller launches, never unlink another owner's replacement lock, and replay a persisted pending launch receipt idempotently after post-spawn write failure.
  it("fails closed on non-git lock dir, serializes stale-lock takeover, preserves replacement locks, and replays post-spawn pending receipts", async () => {
    // 1. Non-git directory fails closed in withIssueLock without calling launch.
    const nonGit = realpathSync(mkdtempSync(join(tmpdir(), "eris-nongit-")));
    cleanups.push(() => rmSync(nonGit, { recursive: true, force: true }));
    put(nonGit, { "doctrine.md": ON });
    const store1: StoredReceipt[] = [];
    append(store1, review(head(1), "session:rev1", "session:author", true));
    const reg1 = await gateway(store1);
    let nonGitLaunches = 0;
    const nonGitRes = await gate(
      nonGit,
      reg1,
      ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(nonGit, "doctrine.md")],
      async () => {
        nonGitLaunches++;
        return { session: "ses_should_not_run" };
      },
    );
    expect(nonGitRes.rc).toBe(3);
    expect(nonGitRes.stderr).toContain("slug: gate-remediate-launch-failed");
    expect(nonGitLaunches).toBe(0);

    // 2. Two concurrent callers racing on a stale lock launch exactly one session.
    const wStale = await world();
    append(wStale.store, review(head(1), "session:rev1", "session:author", true));
    const commonDir = git(wStale.d, "rev-parse", "--path-format=absolute", "--git-common-dir");
    const lockDir = join(commonDir, "eris");
    const lockPath = join(lockDir, `remediate-${ISSUE}.lock`);
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(lockPath, "dead-owner\n");
    const past = new Date(Date.now() - LOCK_STALE_MS - 60_000);
    utimesSync(lockPath, past, past);
    const staleRuns = await Promise.all([wStale.run(), wStale.run()]);
    expect(staleRuns.filter((r) => r.stdout.startsWith("remediate\tlaunched\t1/2"))).toHaveLength(1);
    expect(staleRuns.filter((r) => r.rc === 3 && r.stderr.includes("slug: gate-remediate-raced"))).toHaveLength(1);
    expect(wStale.launches).toHaveLength(1);

    // 3. Owner-verified cleanup: if another owner replaces the lock file mid-flight, finishing the first caller must not unlink it.
    const wOwner = await world();
    append(wOwner.store, review(head(1), "session:rev1", "session:author", true));
    const ownerCommon = git(wOwner.d, "rev-parse", "--path-format=absolute", "--git-common-dir");
    const ownerLock = join(ownerCommon, "eris", `remediate-${ISSUE}.lock`);
    const replacementTmp = join(ownerCommon, "eris", "replacement.tmp");
    const ownerRes = await wOwner.run(async () => {
      expect(existsSync(ownerLock)).toBe(true);
      writeFileSync(replacementTmp, "other-owner-token\n");
      const { renameSync } = await import("node:fs");
      renameSync(replacementTmp, ownerLock);
      return { session: "ses_owner1" };
    });
    expect(ownerRes.rc).toBe(0);
    expect(existsSync(ownerLock)).toBe(true);
    expect(readFileSync(ownerLock, "utf8").trim()).toBe("other-owner-token");

    // 4. Post-spawn receipt write failure leaves pending journal and next run replays the same commentId without double-launching.
    const d4 = repo({ "src/a.ts": "export const x = 0;\n" });
    put(d4, { "doctrine.md": ON });
    const store4: StoredReceipt[] = [];
    append(store4, review(head(1), "session:rev1", "session:author", true));
    const baseAnswer = receiptsAnswer(store4);
    let failFirstPost = true;
    const reg4 = await startRegistry((r) => {
      if (r.method === "POST" && r.path === "/v1/gates/receipts" && failFirstPost) {
        failFirstPost = false;
        return { status: 503, body: JSON.stringify({ status: 503, code: "gates_store_unavailable" }) };
      }
      return baseAnswer(r);
    });
    cleanups.push(() => reg4.close());
    let spawns4 = 0;
    const launch4: LaunchRound = async () => {
      spawns4++;
      return { session: `ses_once_${spawns4}` };
    };
    const firstTry = await gate(d4, reg4, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d4, "doctrine.md")], launch4);
    expect(firstTry.rc).toBe(3);
    expect(spawns4).toBe(1);
    expect(store4).toHaveLength(1);

    const retry = await gate(d4, reg4, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d4, "doctrine.md")], launch4);
    expect(retry.rc).toBe(0);
    expect(retry.stdout).toStartWith("remediate\tlaunched\t1/2\tses_once_1\t");
    expect(spawns4).toBe(1);
    expect(store4).toHaveLength(2);

    // 5. Tampered pending journal pointing artifact outside <git-dir>/eris fails closed with gate-contract-mismatch, and a stale reclaim lock recovers instead of deadlocking.
    const d5 = repo({ "src/a.ts": "export const x = 0;\n" });
    put(d5, { "doctrine.md": ON });
    const store5: StoredReceipt[] = [];
    append(store5, review(head(1), "session:rev1", "session:author", true));
    const reg5 = await gateway(store5);
    const common5 = git(d5, "rev-parse", "--path-format=absolute", "--git-common-dir");
    const erisDir5 = join(common5, "eris");
    mkdirSync(erisDir5, { recursive: true });
    // Stranded stale reclaim lock (> 30s) must be recovered cleanly.
    const reclaim5 = join(erisDir5, `.remediate-${ISSUE}.reclaim.lock`);
    writeFileSync(reclaim5, "dead-reclaimer\n");
    const staleReclaimTime = new Date(Date.now() - 60_000);
    utimesSync(reclaim5, staleReclaimTime, staleReclaimTime);
    // Forged pending journal naming an artifact outside <git-dir>/eris must fail closed without reading/writing it.
    writeFileSync(
      join(erisDir5, `remediate-${ISSUE}.pending.json`),
      JSON.stringify({
        commentId: "pending-evil",
        issue: ISSUE,
        artifact: join(d5, "src/a.ts"),
        record: { round: 1, max_rounds: 2, loop: "fixer", runtime: "claude", session: "ses_x", head: head(1), findings: ["finding-1"], report: "c0" },
      }),
    );
    const evilPending = await gate(d5, reg5, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d5, "doctrine.md")], launch4);
    expect(evilPending.rc).toBe(3);
    expect(evilPending.stderr).toContain("slug: gate-contract-mismatch");
    expect(evilPending.stderr).toContain("unexpected artifact path");
    expect(spawns4).toBe(1);
  });

  // admits: boundary-io: remediateStep must fail closed on listing.invalid > 0 and undecodable receipts during pending-journal recovery, and concurrent OS processes racing on a stale reclaim lock + stale issue lock must serialize to at most one winner.
  it("fails closed on listing.invalid > 0 or undecodable rows, and serializes concurrent multi-process stale reclaim-lock takeovers", async () => {
    // 1. listing.invalid > 0 fails closed with gate-contract-mismatch and 0 launches.
    const d1 = repo({ "src/a.ts": "export const x = 0;\n" });
    put(d1, { "doctrine.md": ON });
    const store1: StoredReceipt[] = [];
    append(store1, review(head(1), "session:rev1", "session:author", true));
    const reg1 = await startRegistry((r) => {
      if (r.method === "GET" && r.path.startsWith("/v1/gates/receipts")) {
        return {
          status: 200,
          body: JSON.stringify({
            issue: ISSUE,
            receipts: store1.map((x) => ({ ...x, marker_version: "v2", source: "marker" })),
            invalid: 1,
            contract_version: V1,
          }),
        };
      }
      return { status: 404, body: JSON.stringify({ code: "not_found" }) };
    });
    cleanups.push(() => reg1.close());
    let spawns1 = 0;
    const invRes = await gate(d1, reg1, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d1, "doctrine.md")], async () => {
      spawns1++;
      return { session: "ses_should_not_launch" };
    });
    expect(invRes.rc).toBe(3);
    expect(invRes.stderr).toContain("slug: gate-contract-mismatch");
    expect(invRes.stderr).toContain("1 comment(s) carry a gate-receipt marker that does not decode");
    expect(spawns1).toBe(0);
    for (const badInvalid of [-1, Number.NaN, 1.5, Number.POSITIVE_INFINITY]) {
      const f = invalidListingFailure(ISSUE, badInvalid, "plan remediation fail-open", "running 'eris gate remediate'");
      expect(f?.slug, String(badInvalid)).toBe("gate-contract-mismatch");
      expect(f?.exit, String(badInvalid)).toBe(3);
      expect(f?.what, String(badInvalid)).toContain("an invalid count of comment(s)");
    }
    expect(invalidListingFailure(ISSUE, 0, "plan remediation fail-open", "running 'eris gate remediate'")).toBeNull();

    // 2. Pending journal replay refuses to run when listing.receipts contains an undecodable row (which may be a hand-off or prior launch).
    const d2 = repo({ "src/a.ts": "export const x = 0;\n" });
    put(d2, { "doctrine.md": ON });
    const store2: StoredReceipt[] = [];
    append(store2, { schema: "gate-receipt@v4", gate: 123, issue: ISSUE });
    const reg2 = await gateway(store2);
    const common2 = git(d2, "rev-parse", "--path-format=absolute", "--git-common-dir");
    const erisDir2 = join(common2, "eris");
    mkdirSync(erisDir2, { recursive: true });
    writeFileSync(
      join(erisDir2, `remediate-${ISSUE}.pending.json`),
      JSON.stringify({
        commentId: "pending-undec",
        issue: ISSUE,
        artifact: join(erisDir2, ["remediate", "round", "1.md"].join("-")),
        record: { round: 1, max_rounds: 2, loop: "fixer", runtime: "claude", session: "ses_p", head: head(1), findings: ["finding-1"], report: "c0" },
      }),
    );
    const undecPending = await gate(d2, reg2, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d2, "doctrine.md")], async () => {
      spawns1++;
      return { session: "ses_never" };
    });
    expect(undecPending.rc).toBe(3);
    expect(undecPending.stderr).toContain("slug: gate-contract-mismatch");
    expect(undecPending.stderr).toContain("cannot reconcile pending remediation journal");
    expect(store2).toHaveLength(1);
    expect(spawns1).toBe(0);

    // 3. Four real OS processes simultaneously racing on BOTH a stale reclaim lock and a stale issue lock yield strictly 1 winner and 3 raced.
    const d3 = repo({ "src/a.ts": "export const x = 0;\n" });
    put(d3, { "doctrine.md": ON });
    const store3: StoredReceipt[] = [];
    append(store3, review(head(1), "session:rev1", "session:author", true));
    const reg3 = await gateway(store3);
    const common3 = git(d3, "rev-parse", "--path-format=absolute", "--git-common-dir");
    const erisDir3 = join(common3, "eris");
    mkdirSync(erisDir3, { recursive: true });
    const lock3 = join(erisDir3, `remediate-${ISSUE}.lock`);
    const reclaim3 = join(erisDir3, `.remediate-${ISSUE}.reclaim.lock`);
    writeFileSync(lock3, "dead-owner\n");
    writeFileSync(reclaim3, "dead-reclaimer\n");
    const staleReclaimIno = lstatSync(reclaim3).ino;
    const evict3 = `${reclaim3}.evict.${staleReclaimIno}.lock`;
    writeFileSync(evict3, "dead-evictor\n");
    const oldTime = new Date(Date.now() - LOCK_STALE_MS - 60_000);
    utimesSync(lock3, oldTime, oldTime);
    utimesSync(reclaim3, oldTime, oldTime);
    utimesSync(evict3, oldTime, oldTime);

    const modUrl = resolve(REPO, "plugins/gate/remediate-run.ts");
    const startAtMs = Date.now() + 300;
    const workerScript = `
      import * as Effect from "effect/Effect";
      import { remediateGate } from ${JSON.stringify(modUrl)};
      const waitMs = ${startAtMs} - Date.now();
      if (waitMs > 0) await Bun.sleep(waitMs);
      const res = await Effect.runPromise(Effect.result(remediateGate({
        issue: ${JSON.stringify(ISSUE)},
        trigger: "final-gates-fail",
        doctrine: ${JSON.stringify(join(d3, "doctrine.md"))},
        cwd: ${JSON.stringify(d3)},
        git: {
          runner: {
            run: async (argv, opts) => {
              const r = Bun.spawnSync(argv, { cwd: opts?.cwd, env: opts?.env });
              return r.exitCode === 0
                ? { kind: "ok", stdout: Buffer.from(r.stdout), stderr: Buffer.from(r.stderr) }
                : { kind: "nonzero", code: r.exitCode, stdout: Buffer.from(r.stdout), stderr: Buffer.from(r.stderr) };
            },
          },
          env: process.env,
        },
        home: ${JSON.stringify(d3)},
        actor: "op@example.com",
        now: new Date("2026-11-18T12:00:00Z"),
        ctx: {
          erisDir: ${JSON.stringify(REPO)},
          env: { PATH: process.env.PATH, HOME: ${JSON.stringify(d3)}, ERIS_YAKS_TOKEN: ${JSON.stringify(["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "A".repeat(43)].join("_"))}, ERIS_YAKS_URL: ${JSON.stringify(reg3.url)} },
          stdout: { write: () => true },
          stderr: { write: () => true },
          format: "text",
        },
        gateDefaults: {},
        launch: async () => {
          await Bun.sleep(500);
          return { session: "ses_race_" + process.pid };
        },
        runtimes: ["claude"],
      })));
      if (res._tag === "Success") console.log("OK:" + res.success.kind);
      else console.log("ERR:" + (res.failure?.slug ?? String(res.failure)));
    `;
    const procs = Array.from({ length: 4 }, () =>
      Bun.spawn([process.execPath, "--no-env-file", "--config=/dev/null", "-e", workerScript], {
        cwd: REPO,
        stdout: "pipe",
        stderr: "pipe",
      }),
    );
    const outputs = await Promise.all(
      procs.map(async (p) => {
        const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
        return { out: out.trim(), err: err.trim(), code };
      }),
    );
    expect(outputs.filter((o) => o.out === "OK:launched"), JSON.stringify(outputs)).toHaveLength(1);
    expect(outputs.filter((o) => o.out === "ERR:gate-remediate-raced").length, JSON.stringify(outputs)).toBeGreaterThanOrEqual(1);
    expect(outputs.filter((o) => o.out === "ERR:gate-remediate-raced" || o.out === "OK:pending"), JSON.stringify(outputs)).toHaveLength(3);
    expect(store3).toHaveLength(2);
  });

  // admits: boundary-io: remediateStep must pass requireMandate: mandateActive into stateOf, write a launching WAL before calling input.launch (deleting on clean error, failing closed on crashed WAL), and withIssueLock must retry lock release past 50ms reclaimLock contention without stranding the issue lock.
  it("enforces mandate_active in remediateStep, guards pre-launch crash window with a two-phase WAL, and retries lock release past 50ms contention", async () => {
    const { existsSync } = await import("node:fs");
    const Effect = await import("effect/Effect");
    const { remediateGate } = await import("../plugins/gate/remediate-run");
    const { doorSignoffScope, GATE_RECEIPT_SCHEMA_V3 } = await import("eris/gates-contract");

    // 1. mandate_active: true (no prose_cutover_at) keeps prose hand-off clear as handed-off (0 launches), while direct-root v3 clears it.
    const d1 = repo({ "src/a.ts": "export const x = 0;\n" });
    put(d1, { "doctrine.md": ON });
    const store1: StoredReceipt[] = [];
    append(store1, review(head(1), "session:rev1", "session:author", true));
    append(store1, {
      schema: "gate-receipt@v2",
      gate: "remediate",
      issue: ISSUE,
      verdict: "BLOCKING",
      artifact: { _tag: "file", path: "/x", sha256: sha256Hex("x") },
      actor: "op@example.com",
      evidence: [],
      recorded_at: "2026-11-18T12:00:02.000Z",
    });
    append(store1, {
      schema: "gate-receipt@v2",
      gate: "remediate",
      issue: ISSUE,
      verdict: "PASS",
      authorized: "alice asked: clear hand-off",
      artifact: { _tag: "file", path: "/x", sha256: sha256Hex("x") },
      actor: "op@example.com",
      evidence: [],
      recorded_at: "2026-11-18T12:00:03.000Z",
    });
    const reg1 = await startRegistry((r) => {
      if (r.method === "GET" && r.path.startsWith("/v1/gates/receipts")) {
        return {
          status: 200,
          body: JSON.stringify({
            issue: ISSUE,
            receipts: store1.map((x) => ({ ...x, marker_version: "v2", source: "olympus" })),
            invalid: 0,
            mandate_active: true,
            contract_version: V1,
          }),
        };
      }
      return { status: 404, body: JSON.stringify({ code: "not_found" }) };
    });
    cleanups.push(() => reg1.close());
    let spawns1 = 0;
    const heldHandOff = await gate(d1, reg1, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d1, "doctrine.md")], async () => {
      spawns1++;
      return { session: "ses_never" };
    });
    expect(heldHandOff.rc).toBe(3);
    expect(heldHandOff.stdout).toStartWith("remediate\thand-off\t");
    expect(spawns1).toBe(0);

    const ROOT = "01JZ8K3M4N5P6Q7R8S9T0V1W3R";
    append(store1, {
      schema: GATE_RECEIPT_SCHEMA_V3,
      gate: "remediate",
      issue: ISSUE,
      verdict: "PASS",
      artifact: { _tag: "file", path: "/x", sha256: sha256Hex("x") },
      actor: "op@example.com",
      evidence: [],
      recorded_at: "2026-11-18T12:00:04.000Z",
      mandate: {
        id: ROOT,
        use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W01",
        root_id: ROOT,
        scope: doorSignoffScope("remediate", ISSUE)!,
        chain_digest: "A".repeat(43),
        attestation: "aa.bb.cc",
      },
    });
    const clearedV3 = await gate(d1, reg1, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d1, "doctrine.md")], async () => {
      spawns1++;
      return { session: "ses_never" };
    });
    expect(clearedV3.rc).toBe(0);
    expect(clearedV3.stdout).toStartWith("remediate\toff\t");
    expect(spawns1).toBe(0);

    // 2. Two-phase WAL: launching journal exists BEFORE input.launch returns, is deleted on clean error, and blocks duplicate launches on crash.
    const d2 = repo({ "src/a.ts": "export const x = 0;\n" });
    put(d2, { "doctrine.md": ON });
    const store2: StoredReceipt[] = [];
    append(store2, review(head(1), "session:rev1", "session:author", true));
    const reg2 = await gateway(store2);
    const common2 = git(d2, "rev-parse", "--path-format=absolute", "--git-common-dir");
    const pendingPath2 = join(common2, "eris", `remediate-${ISSUE}.pending.json`);

    let sawLaunchingDuringLaunch = false;
    const failedLaunch = await gate(d2, reg2, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d2, "doctrine.md")], async () => {
      if (existsSync(pendingPath2)) {
        const j = JSON.parse(readFileSync(pendingPath2, "utf8")) as { status?: string; round?: number };
        sawLaunchingDuringLaunch = j.status === "launching" && j.round === 1;
      }
      throw new Error("simulated clean launch error");
    });
    expect(sawLaunchingDuringLaunch).toBe(true);
    expect(failedLaunch.rc).toBe(3);
    expect(existsSync(pendingPath2)).toBe(false);

    // Simulate crash mid-launch (persisted status: "launching" WAL) -> next invocation refuses fail-closed with 0 spawns!
    mkdirSync(join(common2, "eris"), { recursive: true });
    writeFileSync(
      pendingPath2,
      JSON.stringify({
        status: "launching",
        commentId: "c-crashed-launch",
        issue: ISSUE,
        artifact: join(common2, "eris", ["remediate", "round", "1.md"].join("-")),
        round: 1,
        max_rounds: 2,
        loop: "fixer",
        runtime: "claude",
        head: head(1),
        findings: ["finding-1"],
        report: "c0",
        startedAt: "2026-11-18T12:00:00.000Z",
      }),
    );
    let spawns2 = 0;
    const crashedRefusal = await gate(d2, reg2, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d2, "doctrine.md")], async () => {
      spawns2++;
      return { session: "ses_dup" };
    });
    expect(crashedRefusal.rc).toBe(3);
    expect(crashedRefusal.stderr).toContain("slug: gate-contract-mismatch");
    expect(crashedRefusal.stderr).toContain("exited mid-launch");
    expect(spawns2).toBe(0);
    rmSync(pendingPath2, { force: true });

    // 3. withIssueLock release retry budget survives > 50ms reclaimLock contention (120ms) and still unlinks the issue lock!
    const d3 = repo({ "src/a.ts": "export const x = 0;\n" });
    put(d3, { "doctrine.md": ON });
    const store3: StoredReceipt[] = [];
    append(store3, review(head(1), "session:rev1", "session:author", true));
    const reg3 = await gateway(store3);
    const common3 = git(d3, "rev-parse", "--path-format=absolute", "--git-common-dir");
    const lock3 = join(common3, "eris", `remediate-${ISSUE}.lock`);
    const reclaim3 = join(common3, "eris", `.remediate-${ISSUE}.reclaim.lock`);

    const releaseRes = await Effect.runPromise(
      remediateGate({
        issue: ISSUE,
        trigger: "final-gates-fail",
        doctrine: join(d3, "doctrine.md"),
        cwd: d3,
        git: {
          runner: {
            run: async (argv, opts) => {
              const r = Bun.spawnSync([...argv], { cwd: opts?.cwd, env: opts?.env });
              return r.exitCode === 0
                ? { kind: "ok" as const, code: 0 as const, stdout: Buffer.from(r.stdout), stderr: Buffer.from(r.stderr) }
                : { kind: "exit" as const, code: r.exitCode ?? -1, stdout: Buffer.from(r.stdout), stderr: Buffer.from(r.stderr) };
            },
          },
          env: process.env,
        },
        home: d3,
        actor: "op@example.com",
        now: new Date("2026-11-18T12:00:00Z"),
        ctx: {
          erisDir: REPO,
          env: {
            PATH: process.env.PATH,
            HOME: d3,
            ERIS_YAKS_TOKEN: ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "A".repeat(43)].join("_"),
            ERIS_YAKS_URL: reg3.url,
          },
          stdout: { write: () => true },
          stderr: { write: () => true },
          format: "text",
        },
        gateDefaults: {},
        launch: async () => {
          // Contend on reclaimLock for 120ms (well past the old 50ms retry ceiling) during finalizer release!
          writeFileSync(reclaim3, "contender\n");
          setTimeout(() => {
            rmSync(reclaim3, { force: true });
          }, 120);
          return { session: "ses_release_ok" };
        },
        runtimes: ["claude"],
      }),
    );
    expect(releaseRes.kind).toBe("launched");
    expect(existsSync(lock3)).toBe(false);
  });

  // admits: integration: under mandate_active: true or past prose_cutover_at, remediate hand-off must print exact eris mandate request and eris gate record remediate --mandate commands in gate-remediate-exhausted fix, remediate-handoff.md, and the blocking ask, without prompting retired prose --authorized.
  it("prints exact mandate commands (not retired prose --authorized) on remediate hand-off under Mandate or prose cutover", async () => {
    /** When remediate hand-off prompts --authorized under mandate_active: true, operators follow a dead command that record immediately refuses as prose-grant-retired — observed across gate-remediate-exhausted stderr, remediate-handoff.md, and the blocking ask question. */
    const { doorSignoffScope } = await import("eris/gates-contract");
    const d = repo({ "src/a.ts": "export const x = 0;\n" });
    put(d, { "doctrine.md": DOCTRINE("remediate: { on: [final-gates-fail], loop: fixer, max_rounds: 1, runtime: { default: claude } }") });
    const store: StoredReceipt[] = [];
    append(store, review(head(1), "session:rev1", "session:author", true));
    append(store, {
      schema: "gate-receipt@v2",
      gate: "remediate",
      issue: ISSUE,
      verdict: "AMENDED",
      artifact: { _tag: "file", path: "/r1", sha256: sha256Hex("r1") },
      actor: "op@example.com",
      evidence: [
        {
          kind: "text",
          name: "remediate-round",
          content: JSON.stringify({
            round: 1,
            max_rounds: 1,
            loop: "fixer",
            runtime: "claude",
            session: "ses_1",
            head: head(1),
            findings: ["finding-1"],
            report: "c0",
          }),
          sha256: sha256Hex(
            JSON.stringify({
              round: 1,
              max_rounds: 1,
              loop: "fixer",
              runtime: "claude",
              session: "ses_1",
              head: head(1),
              findings: ["finding-1"],
              report: "c0",
            }),
          ),
        },
      ],
      recorded_at: "2026-11-18T12:00:01.000Z",
    });
    append(store, review(head(2), "session:rev2", "session:ses_1", true));
    const asks = fakeAsks();
    const reg = await startRegistry((r) => {
      if (r.path.startsWith("/v1/asks")) {
        const a = asks.answer(r.method, r.body);
        const body = r.method === "GET" && typeof a.body === "object" && a.body !== null ? { ...a.body, next: null } : a.body;
        return { status: a.status, body: JSON.stringify(body) };
      }
      if (r.method === "GET" && r.path.startsWith("/v1/gates/receipts")) {
        return {
          status: 200,
          body: JSON.stringify({
            issue: ISSUE,
            receipts: store.map((x) => ({ ...x, marker_version: "v2", source: "olympus" })),
            invalid: 0,
            mandate_active: true,
            contract_version: V1,
          }),
        };
      }
      if (r.method === "POST" && r.path === "/v1/gates/receipts") {
        const b = JSON.parse(r.body);
        store.push({ comment_id: b.comment_id, created_at: `2026-11-18T12:00:0${store.length}.000Z`, payload: b.receipt });
        return {
          status: 201,
          body: JSON.stringify({ comment_id: b.comment_id, issue: b.issue, gate: b.receipt.gate, created_at: store.at(-1)!.created_at, record_sha256: sha256Hex(JSON.stringify(b.receipt)), contract_version: V1 }),
        };
      }
      return { status: 404, body: JSON.stringify({ code: "not_found" }) };
    });
    cleanups.push(() => reg.close());

    const res = await gate(d, reg, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d, "doctrine.md")], async () => ({ session: "ses_never" }), { raiseAsk: raiseNotice });
    const scope = doorSignoffScope("remediate", ISSUE)!;
    const reqCmd = `eris mandate request --scope "${scope}" --wait`;
    const recCmd = `eris gate record remediate --issue ${ISSUE} --verdict PASS --artifact <note> --mandate <handle>`;

    expect(res.rc).toBe(3);
    expect(res.stderr).toContain("slug: gate-remediate-exhausted");
    expect(res.stderr).toContain(reqCmd);
    expect(res.stderr).toContain(recCmd);
    expect(res.stderr).not.toContain("--authorized");

    const handoffFile = join(git(d, "rev-parse", "--path-format=absolute", "--git-dir"), "eris", "remediate-handoff.md");
    const handoffText = readFileSync(handoffFile, "utf8");
    expect(handoffText).toContain(reqCmd);
    expect(handoffText).toContain(recCmd);
    expect(handoffText).not.toContain("--authorized");

    expect(asks.rows).toHaveLength(1);
    expect(asks.rows[0]!.question).toContain(reqCmd);
    expect(asks.rows[0]!.question).toContain(recCmd);
    expect(asks.rows[0]!.question).not.toContain("--authorized");

    // Re-running once hand-off is already recorded (plan.kind === "handed-off") must also emit mandate commands.
    const rerun = await gate(d, reg, ["remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--doctrine", join(d, "doctrine.md")], async () => ({ session: "ses_never" }), { raiseAsk: raiseNotice });
    expect(rerun.rc).toBe(3);
    expect(rerun.stderr).toContain("slug: gate-remediate-exhausted");
    expect(rerun.stderr).toContain(reqCmd);
    expect(rerun.stderr).toContain(recCmd);
    expect(rerun.stderr).not.toContain("--authorized");
  });
});
