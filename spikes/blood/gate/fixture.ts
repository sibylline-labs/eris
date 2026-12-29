/** Sandbox for `eris gate check | record`: real git checkouts, a 0600 login, and a loopback gateway listing receipts per issue. */

import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";

export interface Case {
  name: string;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  stdin?: string;
  bench?: boolean;
}

const sha = (d: string | Uint8Array) => createHash("sha256").update(d).digest("hex");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const SECRET = ["ghp", "Zk3vQ9xW7bN2mR8tY5cL1pD6sF4gH0jKaBcE"].join("_");

const WORDS = "receipt gate plan surface migration worker queue retry schema bearer origin digest artifact verdict rollout cache invariant boundary loop evidence".split(" ");
/** Deterministic markdown of about `bytes` bytes, compressible like prose. */
function prose(title: string, bytes: number): string {
  let seed = 7;
  for (const c of title) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  let out = `# ${title}\n\n`;
  while (out.length < bytes) {
    let line = "-";
    for (let i = 0; i < 12; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      line += ` ${WORDS[(seed >>> 8) % WORDS.length]}${(seed >>> 20) % 37}`;
    }
    out += `${line}\n`;
  }
  return out;
}

/** `prose` that stays large once compressed: hex noise. */
const noise = (bytes: number): string => {
  let out = "";
  for (let i = 0; out.length < bytes; i++) out += `${sha(`n${i}`)}\n`;
  return out;
};

const copyOf = (body: string | Uint8Array) => {
  const b = Buffer.from(body as string);
  return { encoding: "gzip+base64", content: gzipSync(b).toString("base64"), bytes: b.byteLength };
};

export async function setup(dir: string): Promise<{ cases: Case[]; unported: Case[]; posts: { body: string }[]; requests: string[]; stop(): Promise<void> }> {
  mkdirSync(dir, { recursive: true });
  const root = realpathSync(dir);
  // Ends eris's manifest walk at the sandbox (which may sit inside a repo with an eris.yaml); git never looks here (GIT_CEILING_DIRECTORIES).
  mkdirSync(join(root, ".git"), { recursive: true });
  writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/none\n");
  const home = join(root, "home");
  mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
  const PATH = process.env.PATH ?? "/usr/bin:/bin";
  const gitEnv = { PATH, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_DATE: "2026-11-01T10:00:00Z", GIT_COMMITTER_DATE: "2026-11-01T10:00:00Z" };
  const git = (cwd: string, ...args: string[]): string => {
    const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], { cwd, env: gitEnv });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  };
  const put = (at: string, rel: string, body: string | Uint8Array) => {
    mkdirSync(dirname(join(at, rel)), { recursive: true });
    writeFileSync(join(at, rel), body);
  };
  const init = (name: string, slug: string) => {
    const at = join(root, name);
    mkdirSync(at, { recursive: true });
    git(at, "init", "-q", "-b", "main");
    git(at, "remote", "add", "origin", slug);
    return at;
  };
  const commit = (at: string, files: Record<string, string | Uint8Array>, msg = "c") => {
    for (const [rel, body] of Object.entries(files)) put(at, rel, body);
    git(at, "add", "-A");
    git(at, "commit", "-q", "-m", msg);
    return git(at, "rev-parse", "HEAD");
  };
  const pushed = (at: string, branch: string, rev = "HEAD") => git(at, "update-ref", `refs/remotes/origin/${branch}`, rev);

  // --- the main checkout ---------------------------------------------------------------------------
  const A = {
    scope: prose("Scope: widget receipts", 4_000),
    premise: prose("Premises observed", 7_500),
    plan: prose("Plan: widget receipts", 22_000),
    review: prose("Plan review", 9_000),
    docs: prose("Docs and skills", 2_500),
  };
  const bin = new Uint8Array(512).map((_, i) => (i * 7) & 255);
  const repo = init("repo", "https://github.com/acme/widgets.git");
  commit(repo, { "README.md": "# widgets\n", "docs/moved.md": "on main\n" }, "init");
  pushed(repo, "main");
  git(repo, "checkout", "-q", "-b", "lag");
  commit(repo, { "notes/lag.md": "old\n" });
  git(repo, "checkout", "-q", "-b", "lag-tip");
  commit(repo, { "notes/lag.md": "new\n" });
  pushed(repo, "lag");
  git(repo, "checkout", "-q", "main");
  git(repo, "branch", "-q", "-D", "lag-tip");
  git(repo, "checkout", "-q", "-b", "far");
  const farSha = commit(repo, { "notes/far.md": "far\n" });
  pushed(repo, "far");
  git(repo, "checkout", "-q", "main");
  git(repo, "branch", "-q", "-D", "far");
  git(repo, "checkout", "-q", "-b", "team/abc-7-old");
  commit(repo, { "notes/issue-only.md": "issue branch\n" });
  git(repo, "checkout", "-q", "main");
  git(repo, "checkout", "-q", "-b", "wt-dirty");
  commit(repo, { "notes/wt.md": "clean\n" });
  git(repo, "checkout", "-q", "main");
  git(repo, "checkout", "-q", "-b", "wt-behind");
  commit(repo, { "notes/behind.md": "v1\n" });
  git(repo, "checkout", "-q", "-b", "tmp");
  commit(repo, { "notes/behind.md": "v2\n" });
  pushed(repo, "wt-behind");
  git(repo, "checkout", "-q", "main");
  git(repo, "branch", "-q", "-D", "tmp");
  for (const [b, body] of [["gt-17-only", "issue branch\n"], ["team/gt-18-a", "same\n"], ["gt-18-b", "different\n"]] as const) {
    git(repo, "checkout", "-q", "-b", b, "main");
    commit(repo, { "notes/keyed.md": body });
  }
  git(repo, "checkout", "-q", "-b", "abc-7-widgets", "main");
  symlinkSync("scope.md", (mkdirSync(join(repo, "thoughts"), { recursive: true }), join(repo, "thoughts/link.md")));
  const head = commit(repo, {
    "thoughts/scope.md": A.scope,
    "thoughts/premise.md": A.premise,
    "thoughts/plan.md": A.plan,
    "thoughts/review.md": A.review,
    "thoughts/docs.md": A.docs,
    "thoughts/image.bin": bin,
    "thoughts/empty.md": "",
    "thoughts/noise.md": noise(90_000),
    "thoughts/secret.md": `token ${SECRET}\n`,
    "thoughts/uni \u00e9\u4e2d.md": "non-ascii name\n",
  });
  pushed(repo, "abc-7-widgets");
  git(repo, "worktree", "add", "-q", join(root, "wt-dirty"), "wt-dirty");
  put(join(root, "wt-dirty"), "notes/wt.md", "dirty\n");
  git(repo, "worktree", "add", "-q", join(root, "wt-behind"), "wt-behind");
  mkdirSync(join(repo, "sub"), { recursive: true });
  put(repo, "sub/untracked.md", "untracked\n");

  git(repo, "config", "user.email", "tess@example.com");
  git(repo, "config", "user.name", " @T\u00e9ss Er ");

  // --- other checkouts -----------------------------------------------------------------------------
  const gadgets = init("gadgets", "git@github.com:acme/gadgets.git");
  commit(gadgets, { "g.md": "gadget\n" });
  pushed(gadgets, "main");
  const harness = join(home, ".eris", "harness");
  mkdirSync(harness, { recursive: true });
  git(harness, "init", "-q", "-b", "main");
  git(harness, "remote", "add", "origin", "https://github.com/acme/harness");
  commit(harness, { "h.md": "harness\n" });
  // A second checkout of the same repo, one commit ahead on main and dirty there.
  const twin = join(root, "twin");
  git(root, "clone", "-q", "--no-hardlinks", repo, twin);
  git(twin, "remote", "set-url", "origin", "https://github.com/ACME/Widgets.git");
  git(twin, "checkout", "-q", "main");
  const twinSha = commit(twin, { "docs/moved.md": "moved on twin\n" });
  // Unpushed and detached checkouts, for record.
  const unpushed = init("unpushed", "http://127.0.0.1:1/git/acme/unpushed");
  commit(unpushed, { "n.md": "n\n" });
  // Commits no local remote ref holds: one is origin's own tip, one an ancestor of a tip held here, one neither.
  const lsTip = init("ls-tip", "x");
  const lsTipSha = commit(lsTip, { "n.md": "n\n" });
  const lsBehind = init("ls-behind", "x");
  commit(lsBehind, { "n.md": "n\n" });
  git(lsBehind, "checkout", "-q", "-b", "next");
  const lsBehindSha = commit(lsBehind, { "m.md": "m\n" });
  git(lsBehind, "checkout", "-q", "main");
  const lsNone = init("ls-none", "x");
  commit(lsNone, { "n.md": "n\n" });
  const detached = init("detached", "ssh://git@example.invalid/acme/detached.git");
  commit(detached, { "n.md": "n\n" });
  pushed(detached, "main");
  git(detached, "checkout", "-q", "--detach");
  const nohost = init("nohost", "/srv/git/thing");
  commit(nohost, { "n.md": "n\n" });
  const plain = join(root, "plain");
  mkdirSync(plain, { recursive: true });
  put(plain, "note.md", "a note\n");
  put(plain, "gate.txt", "changed since\n");
  writeFileSync(join(home, ".eris", "clones.json"), JSON.stringify({ clones: { "acme/gadgets": gadgets, "acme/absent": join(root, "nowhere") } }));
  const twinMap = join(root, "twin-clones.json");
  writeFileSync(twinMap, JSON.stringify({ clones: { "acme/widgets": twin } }));

  // --- receipts ------------------------------------------------------------------------------------
  let n = 0;
  const base = Date.UTC(2026, 10, 2, 9, 0, 0);
  const row = (payload: Record<string, unknown>, over: Record<string, unknown> = {}) => {
    const i = n++;
    return {
      comment_id: `c0ffee00-0000-4000-8000-${String(i).padStart(12, "0")}`,
      created_at: new Date(base + i * 61_000).toISOString(),
      marker_version: "v2",
      payload,
      source: "olympus",
      record_sha256: sha(JSON.stringify(payload)),
      author: { kind: "app", name: null },
      ...over,
    };
  };
  const text = (content: string) => ({ kind: "text", content, sha256: sha(content) });
  const gitArt = (path: string, body: string | Uint8Array, over: Record<string, unknown> = {}) => ({ _tag: "git", repo: "acme/widgets", ref: "abc-7-widgets", commit: head, path, sha256: sha(body), ...over });
  const fileArt = (path: string, body: string | Uint8Array, over: Record<string, unknown> = {}) => ({ _tag: "file", path, sha256: sha(body), ...over });
  const rec = (issue: string, gate: string, verdict: string, artifact: unknown, over: Record<string, unknown> = {}) => ({
    schema: "gate-receipt@v2",
    gate,
    issue,
    verdict,
    artifact,
    actor: "session:0f1e2d3c-aaaa-bbbb-cccc-0123456789ab",
    actor_info: { kind: "session", name: "widgets", runtime: "claude" },
    evidence: [text(`${gate} read the artifact end to end`)],
    recorded_at: "2026-11-02T08:59:58.123Z",
    ...over,
  });

  const store: Record<string, { rows?: unknown[]; extra?: Record<string, unknown>; status?: number; code?: string; raw?: string; headers?: Record<string, string> }> = {};
  const five = ["understand-scope", "premise-gate", "plan-review", "docs-and-skills", "verify-adversarial"] as const;
  const bodies = [A.scope, A.premise, A.plan, A.review, A.docs];
  const paths = ["thoughts/scope.md", "thoughts/premise.md", "thoughts/plan.md", "thoughts/docs.md", "thoughts/review.md"];
  const of = (p: string) => ({ "thoughts/scope.md": A.scope, "thoughts/premise.md": A.premise, "thoughts/plan.md": A.plan, "thoughts/docs.md": A.docs, "thoughts/review.md": A.review })[p]!;

  // The realistic issue: 40 receipts over 9 gates, reruns and blocked rounds included, the latest of the five passing.
  const big: unknown[] = [];
  const gates9 = [...five, "prd-review", "posture-check", "sdk-check", "improvement"];
  for (let i = 0; i < 40; i++) {
    const gate = gates9[i % gates9.length]!;
    const k = i % five.length;
    const last = i >= 40 - gates9.length;
    const p = last && five.includes(gate as never) ? paths[five.indexOf(gate as never)]! : paths[k]!;
    const verdict = last ? "PASS" : i % 7 === 3 ? "BLOCKING" : i % 5 === 4 ? "AMENDED" : "PASS";
    const body = last ? of(p) : `${bodies[k]}\nround ${i}\n`;
    const log = prose(`test run ${i}`, 3_000);
    big.push(
      row(
        rec("ABC-7", gate, verdict, gitArt(p, body, verdict === "BLOCKING" ? {} : { copy: copyOf(body) }), {
          rubrics: ["plan-shape@1"],
          user_impact: "U1",
          evidence: [text(`${gate} round ${i}: ${WORDS.slice(i % 9).join(" ")}`), text(`commit ${head}`), ...(i % 3 === 0 ? [{ kind: "test-run", name: "suite.log", content: log, sha256: sha(log) }] : [])],
        }),
      ),
    );
  }
  store["ABC-7"] = { rows: big };

  const one = (key: string, payload: Record<string, unknown>, more: { rows?: unknown[]; extra?: Record<string, unknown> } = {}) => (store[key] = { rows: [row(payload), ...(more.rows ?? [])], ...(more.extra !== undefined ? { extra: more.extra } : {}) });
  const scope = gitArt("thoughts/scope.md", A.scope);
  const missingCopy = "kept only as a copy\n";
  const storedBody = "kept only in the store\n";

  one("ST-1", rec("ST-1", "plan-review", "BLOCKING", scope));
  one("ST-2", rec("ST-2", "plan-review", "SKIPPED", scope, { authorized: "Pat asked: skip it", reason: "not needed here" }));
  one("ST-3", rec("ST-3", "plan-review", "SKIPPED", scope));
  one("ST-4", rec("ST-4", "plan-review", "AMENDED", scope));
  one("ST-5", rec("ST-5", "plan-review", "PASS", gitArt("thoughts/scope.md", "earlier bytes")));
  one("ST-6", rec("ST-6", "plan-review", "PASS", scope, { evidence: [text("fine"), { kind: "log", name: "x.log", content: "tampered", sha256: sha("original") }] }));
  one("ST-7", rec("ST-7", "plan-review", "PASS", gitArt("w.md", "w", { repo: "acme/elsewhere" })));
  one("ST-8", rec("ST-8", "plan-review", "PASS", gitArt("w.md", missingCopy, { repo: "acme/elsewhere", copy: copyOf(missingCopy) })));
  one("ST-9", rec("ST-9", "plan-review", "PASS", gitArt("w.md", missingCopy, { repo: "acme/elsewhere", copy: { ...copyOf(missingCopy), bytes: 3 } })));
  one("ST-10", rec("ST-10", "plan-review", "PASS", gitArt("w.md", missingCopy, { repo: "acme/elsewhere", copy: { encoding: "gzip+base64", content: "bm90IGd6aXA=", bytes: 3 } })));
  one("ST-11", rec("ST-11", "plan-review", "PASS", gitArt("w.md", storedBody, { repo: "acme/elsewhere" })));
  one("ST-12", rec("ST-12", "plan-review", "PASS", fileArt(join(plain, "note.md"), "a note\n")));
  one("ST-13", rec("ST-13", "plan-review", "PASS", fileArt(join(plain, "gate.txt"), "as it was\n")));
  one("ST-14", rec("ST-14", "plan-review", "PASS", fileArt(join(plain, "gone.md"), "gone\n")));
  one("ST-15", rec("ST-15", "plan-review", "PASS", fileArt(join(plain, "gone.md"), missingCopy, { copy: copyOf(missingCopy) })));
  one("ST-16", rec("ST-16", "plan-review", "PASS", fileArt(join(plain, "gone.md"), storedBody)));
  one("ST-17", rec("ST-17", "plan-review", "PASS", fileArt("note.md", "a note\n")));
  one("ST-18", rec("ST-18", "plan-review", "PASS", fileArt(join(plain, "gone.md"), missingCopy, { copy: { ...copyOf("other"), bytes: 5 } })));
  one("ST-19", rec("ST-19", "plan-review", "PASS", gitArt("w.md", "store lies\n", { repo: "acme/elsewhere" })));
  // Git location cases, all judged from the main checkout unless the case says otherwise.
  one("GT-1", rec("GT-1", "plan-review", "PASS", gitArt("notes/lag.md", "new\n", { ref: "lag" })));
  one("GT-2", rec("GT-2", "plan-review", "PASS", gitArt("notes/far.md", "far\n", { ref: "far", commit: farSha })));
  one("GT-3", rec("GT-3", "plan-review", "PASS", gitArt("notes/far.md", "far\n", { ref: farSha })));
  one("ABC-70", rec("ABC-70", "plan-review", "PASS", gitArt("notes/nowhere.md", "x", { ref: "deleted" })));
  one("GT-5", rec("GT-5", "plan-review", "PASS", gitArt("thoughts/scope.md", A.scope, { ref: "deleted" })));
  one("GT-6", rec("GT-6", "plan-review", "PASS", gitArt("notes/wt.md", "clean\n", { ref: "wt-dirty" })));
  one("GT-7", rec("GT-7", "plan-review", "PASS", gitArt("notes/behind.md", "v2\n", { ref: "wt-behind" })));
  one("GT-8", rec("GT-8", "plan-review", "PASS", gitArt("g.md", "gadget\n", { repo: "ACME/gadgets", ref: "main", commit: undefined })));
  one("GT-9", rec("GT-9", "plan-review", "PASS", gitArt("h.md", "harness\n", { repo: "acme/harness", ref: "main", commit: undefined })));
  one("GT-10", rec("GT-10", "plan-review", "PASS", gitArt("thoughts/image.bin", bin)));
  one("GT-11", rec("GT-11", "plan-review", "PASS", gitArt("thoughts/link.md", "scope.md")));
  one("GT-12", rec("GT-12", "plan-review", "PASS", gitArt("thoughts/uni \u00e9\u4e2d.md", "non-ascii name\n")));
  one("GT-13", rec("GT-13", "plan-review", "PASS", gitArt("thoughts/empty.md", "")));
  one("GT-14", rec("GT-14", "plan-review", "PASS", gitArt("docs/moved.md", "on main\n", { ref: "main", commit: undefined })));
  one("GT-15", rec("GT-15", "plan-review", "PASS", gitArt("docs/moved.md", "moved on twin\n", { ref: "main", commit: twinSha })));
  one("GT-16", rec("GT-16", "plan-review", "PASS", gitArt("sub/untracked.md", "untracked\n", { ref: "deleted" })));
  one("GT-17", rec("GT-17", "plan-review", "PASS", gitArt("notes/keyed.md", "issue branch\n", { ref: "deleted" })));
  one("GT-18", rec("GT-18", "plan-review", "PASS", gitArt("notes/keyed.md", "same\n", { ref: "deleted" })));
  one("ST-20", rec("ST-20", "plan-review", "SKIPPED", scope, { authorized: "\u201cPat asked: skip it\u201d".slice(1) }));
  // ABC-7's own keyed branches hold a file no ref names.
  store["ABC-71"] = { rows: [row(rec("ABC-71", "plan-review", "PASS", gitArt("notes/issue-only.md", "issue branch\n", { ref: "deleted" })))] };
  // Order and time.
  const tie = "2026-11-02T10:00:00.000Z";
  store["TM-1"] = { rows: [row(rec("TM-1", "plan-review", "PASS", scope), { created_at: tie }), row(rec("TM-1", "plan-review", "BLOCKING", scope), { created_at: tie })] };
  store["TM-2"] = { rows: [row(rec("TM-2", "plan-review", "PASS", scope), { created_at: "2026-11-02T10:00:00.000000002Z" }), row(rec("TM-2", "plan-review", "BLOCKING", scope), { created_at: "2026-11-02T12:00:00.000000001+02:00" })] };
  store["TM-3"] = { rows: [row(rec("TM-3", "plan-review", "PASS", scope)), row(rec("TM-3", "plan-review", "BLOCKING", scope), { created_at: "2026-02-30T10:00:00Z" })] };
  store["TM-4"] = { rows: [row(rec("OTHER-1", "plan-review", "PASS", scope)), row(rec("TM-4", "premise-gate", "PASS", scope))] };
  one("CO-1", rec("CO-1", "plan-review", "SKIPPED", scope, { authorized: "Pat asked: skip it" }), { extra: { prose_cutover_at: "2026-11-01T00:00:00Z", mandate_active: true } });
  one("CO-2", rec("CO-2", "plan-review", "SKIPPED", scope, { authorized: "Pat asked: skip it" }), { extra: { prose_cutover_at: "2027-11-01T00:00:00Z" } });
  one("CO-3", rec("CO-3", "plan-review", "PASS", scope), { extra: { prose_cutover_at: null, mandate_active: false } });
  one("CO-4", rec("CO-4", "plan-review", "PASS", scope), { extra: { prose_cutover_at: "yesterday" } });
  // Listings the contract refuses.
  one("BAD-1", { ...rec("BAD-1", "plan-review", "PASS", scope), verdict: "MAYBE" });
  one("BAD-2", { ...rec("BAD-2", "plan-review", "PASS", scope), schema: "gate-receipt@v9" });
  one("BAD-3", rec("BAD-3", "plan-review", "PASS", scope), { extra: { invalid: 2 } });
  one("BAD-4", { ...rec("BAD-4", "Plan Review", "PASS", scope) });
  one("BAD-5", rec("BAD-5", "plan-review", "PASS", gitArt("../up.md", "x")));
  one("BAD-6", { ...rec("BAD-6", "plan-review", "PASS", scope), recorded_at: "2026-11-02 08:59" });
  one("BAD-7", rec("BAD-7", "plan-review", "PASS", scope), { extra: { issue: "BAD-8" } });
  store["EMPTY-1"] = { rows: [] };
  store["HT-1"] = { status: 401, code: "invalid_token" };
  store["HT-2"] = { status: 403, code: "entitlement_required" };
  store["HT-3"] = { status: 404, code: "issue_not_found" };
  store["HT-4"] = { status: 503, code: "linear_unavailable" };
  store["HT-5"] = { status: 409, code: "linear_disconnected" };
  store["HT-6"] = { status: 418, code: "made_up_code" };
  store["HT-7"] = { status: 404, code: "not_found" };
  store["HT-8"] = { status: 409, code: "doctrine_out_of_date" };
  store["HT-9"] = { rows: [row(rec("HT-9", "plan-review", "PASS", scope))], headers: { "x-gates-policy-stale": "soft", "x-gates-policy-sha": "0123456789ab" } };
  store["HT-10"] = { rows: [row(rec("HT-10", "plan-review", "PASS", scope))], headers: { "x-gates-policy-stale": "hard" } };
  // Receipts the port refuses to judge.
  store["UN-1"] = { status: 429, code: "rate_limited", headers: { "retry-after": "0" } };
  one("UN-2", { ...rec("UN-2", "plan-review", "PASS", scope), schema: "gate-receipt@v3" });
  store["UN-3"] = { rows: [row({ schema: "gate-receipt@v1", gate: "plan-review", issue: "UN-3", verdict: "PASS", artifact: { path: "x", sha256: sha("x") }, actor: "a", evidence: [], recorded_at: "2026-11-02T08:59:58Z" }, { marker_version: "v1" })] };
  one("UN-4", rec("UN-4", "plan-review", "SKIPPED", scope, { authorized: "doctrine:builder" }));
  one("UN-5", rec("UN-5", "remediate", "BLOCKING", scope));
  one("UN-6", rec("UN-6", "plan-review", "PASS", scope, { evidence: [{ kind: "screenshot", name: "a.png", content_type: "image/png", bytes: 3, sha256: sha("abc"), asset_url: `https://${["uploads", "linear", "app"].join(".")}/a.png` }] }));
  one("UN-7", rec("UN-7", "plan-review", "PASS", fileArt(join(plain, "gone.diff"), "d"), { evidence: [text(`diff-rebuild: repo=acme/widgets base=${"a".repeat(40)} head=${"b".repeat(40)}`)] }));
  store["UN-8"] = { raw: '{"issue":"UN-8","receipts":[' };
  one("UN-9", rec("UN-9", "plan-review", "SKIPPED", scope, { authorized: "\u201cRepo:no-eris-yaml" }));

  const copies: Record<string, unknown> = {
    [sha(storedBody)]: { sha256: sha(storedBody), ...copyOf(storedBody), contract_version: "gates-contract/v1.2" },
    [sha("store lies\n")]: { sha256: sha("something else"), ...copyOf("something else"), contract_version: "gates-contract/v1.2" },
  };

  const posts: { body: string }[] = [];
  const requests: string[] = [];
  const tips: Record<string, string> = { "/git/acme/ls-tip": lsTipSha, "/git/acme/ls-behind": lsBehindSha, "/git/acme/ls-none": "1".repeat(40) };
  const problem = (status: number, code: string, headers: Record<string, string> = {}) => new Response(JSON.stringify({ status, code }), { status, headers: { "content-type": "application/problem+json", ...headers } });
  // Bodies are rendered once: the gateway's cost must not depend on which client asks.
  const rendered = new Map<string, string>();
  for (const [issue, s] of Object.entries(store)) if (s.rows !== undefined) rendered.set(issue, JSON.stringify({ issue, receipts: s.rows, invalid: 0, contract_version: "gates-contract/v1", ...s.extra }));
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.startsWith("/git/")) {
        // git's dumb HTTP protocol: enough of it for ls-remote.
        const sha = tips[url.pathname.replace(/\/info\/refs$/, "")];
        return sha !== undefined ? new Response(`${sha}\trefs/heads/main\n`, { headers: { "content-type": "text/plain" } }) : new Response("", { status: 404 });
      }
      requests.push(`${req.method} ${url.pathname}${url.search} accept=${req.headers.get("accept")} type=${req.headers.get("content-type")} sha=${req.headers.get("x-eris-policy-sha")}`);
      if (requests.length > 64) requests.shift();
      if (req.headers.get("authorization") !== `Bearer ${LOGIN}`) return problem(401, "invalid_token");
      if (req.method === "GET" && url.pathname === "/v1/gates/receipts") {
        const issue = url.searchParams.get("issue") ?? "";
        const s = store[issue];
        if (s === undefined) return problem(404, "issue_not_found");
        if (s.status !== undefined) return problem(s.status, s.code!, s.headers);
        return new Response(s.raw ?? rendered.get(issue)!, { headers: { "content-type": "application/json", ...s.headers } });
      }
      if (req.method === "GET" && url.pathname.startsWith("/v1/gates/artifacts/")) {
        const copy = copies[url.pathname.slice("/v1/gates/artifacts/".length)];
        return copy === undefined ? problem(404, "artifact_not_found") : Response.json(copy);
      }
      if (req.method === "POST" && url.pathname === "/v1/gates/receipts") {
        const body = await req.text();
        posts.push({ body });
        if (posts.length > 64) posts.shift();
        const b = JSON.parse(body) as { issue: string; receipt: { gate: string } };
        if (b.issue === "WR-422") return problem(422, "receipt_invalid");
        if (b.issue === "WR-500") return problem(500, "internal");
        if (b.issue === "WR-3") return Response.json({ comment_id: LOGIN.slice(-14), issue: b.issue, gate: b.receipt.gate, created_at: "2026-11-03T09:00:00.000Z", contract_version: "gates-contract/v1" }, { status: 201 });
        if (b.issue === "WR-4") return Response.json({ comment_id: "x", issue: b.issue, gate: b.receipt.gate, created_at: "soon", contract_version: "gates-contract/v1" }, { status: 201 });
        // A fixed id, so stdout is the same on every run.
        return Response.json({ comment_id: "feedface-0000-4000-8000-000000000001", issue: b.issue, gate: b.receipt.gate, created_at: "2026-11-03T09:00:00.000Z", ...(b.issue === "WR-2" ? {} : { record_sha256: sha("stored") }), contract_version: "gates-contract/v1" }, { status: 201 });
      }
      return problem(404, "not_found");
    },
  });
  const gateway = `http://127.0.0.1:${server.port}`;
  for (const [at, name] of [[lsTip, "ls-tip"], [lsBehind, "ls-behind"], [lsNone, "ls-none"]] as const) git(at, "remote", "set-url", "origin", `${gateway}/git/acme/${name}`);
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: gateway, token: LOGIN }), { mode: 0o600 });

  // --- cases ---------------------------------------------------------------------------------------
  const env: Record<string, string> = { HOME: home, PATH, ERIS_DIR: "/r", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: root, USER: "tester", LANG: "en_US.UTF-8", ...(process.env.ERIS_CACHE_DIR !== undefined ? { ERIS_CACHE_DIR: process.env.ERIS_CACHE_DIR } : {}) };
  const homeWith = (name: string, body: string | null, mode = 0o600) => {
    const h = join(root, name);
    mkdirSync(join(h, ".eris"), { recursive: true, mode: 0o700 });
    if (body !== null) writeFileSync(join(h, ".eris", "yaks.json"), body, { mode });
    return h;
  };
  const noLogin = homeWith("home-none", null);
  const loose = homeWith("home-loose", JSON.stringify({ url: gateway, token: LOGIN }), 0o644);
  const broken = homeWith("home-broken", "{ not json");
  const cleartext = homeWith("home-http", JSON.stringify({ url: "http://example.com", token: LOGIN }));

  const cases: Case[] = [];
  const check = (name: string, issue: string, gates = "plan-review", over: Partial<Case> & { more?: string[] } = {}) => {
    const { more, ...rest } = over;
    cases.push({ name, argv: ["gate", "check", "--issue", issue, "--gates", gates, ...(more ?? [])], env, cwd: repo, ...rest });
  };
  check("check-5-pass", "ABC-7", five.join(","), { bench: true });
  check("check-5-pass-ids", "ABC-7", five.join(","), { more: ["--ids"] });
  check("check-9-mixed", "ABC-7", [...five, "prd-review", "never-run", "posture-check"].join(","));
  check("check-joined-flags", "ABC-7", "x", {});
  cases[cases.length - 1]!.argv = ["gate", "check", "--gates= plan-review , premise-gate,", "--issue=ABC-7"];
  check("check-subdir", "ABC-7", five.join(","), { cwd: join(repo, "sub") });
  check("check-outside-git", "ABC-7", "plan-review,premise-gate", { cwd: plain });
  check("check-twice-named", "ABC-7", "plan-review,plan-review");
  for (const k of Object.keys(store).filter((x) => /^(ST|GT|TM|CO|BAD|EMPTY|HT)-|^ABC-7[01]$/.test(x))) check(`check-${k}`, k, "plan-review", k === "ST-17" ? { cwd: plain } : {});
  check("check-missing-ids", "EMPTY-1", "plan-review,premise-gate", { more: ["--ids"] });
  check("check-issue-unknown", "NOPE-1");
  const twinEnv = { ...env, ERIS_CLONES_FILE: twinMap };
  for (const k of ["GT-1", "GT-2", "GT-5", "GT-6", "GT-7", "GT-14", "GT-15", "GT-16", "ABC-70", "ABC-71"]) check(`check-twin-${k}`, k, "plan-review", { env: twinEnv });
  check("check-twin-only", "GT-15", "plan-review", { env: twinEnv, cwd: plain });
  check("check-twin-cwd", "GT-14", "plan-review", { env: twinEnv, cwd: twin });
  check("check-from-worktree", "GT-6", "plan-review", { cwd: join(root, "wt-dirty") });
  check("check-harness-env", "GT-8", "plan-review", { env: { ...env, ERIS_CLONES_FILE: "/dev/null", ERIS_HARNESS_CLONE: gadgets } });
  check("check-bad-issue", "abc-7");
  check("check-zero-issue", "ABC-0");
  check("check-bad-gates", "ABC-7", "Plan,plan_review,plan-review,supercalifragilisticexpialidocious_X9");
  check("check-empty-gates", "ABC-7", ",");
  check("check-no-login", "ABC-7", "plan-review", { env: { ...env, HOME: noLogin } });
  check("check-loose-login", "ABC-7", "plan-review", { env: { ...env, HOME: loose } });
  check("check-broken-login", "ABC-7", "plan-review", { env: { ...env, HOME: broken } });
  check("check-cleartext-login", "ABC-7", "plan-review", { env: { ...env, HOME: cleartext } });
  check("check-env-token", "ABC-7", "plan-review", { env: { ...env, HOME: noLogin, ERIS_YAKS_TOKEN: LOGIN, ERIS_YAKS_URL: `${gateway}/` } });
  check("check-env-token-no-url", "ABC-7", "plan-review", { env: { ...env, HOME: noLogin, ERIS_YAKS_TOKEN: LOGIN } });
  check("check-wrong-token", "ABC-7", "plan-review", { env: { ...env, ERIS_YAKS_TOKEN: LOGIN.replace("AbCdEf", "ZbCdEf") } });
  cases.push({ name: "check-no-issue", argv: ["gate", "check", "--gates", "plan-review"], env, cwd: repo });
  cases.push({ name: "check-no-gates", argv: ["gate", "check", "--issue", "ABC-7"], env, cwd: repo });
  cases.push({ name: "check-nothing", argv: ["gate", "check"], env, cwd: repo });

  const record = (name: string, args: string[], over: Partial<Case> = {}) => cases.push({ name: `record-${name}`, argv: ["gate", "record", ...args], env, cwd: repo, ...over });
  const pass = (artifact: string, issue = "WR-1", verdict = "PASS") => ["plan-review", "--issue", issue, "--verdict", verdict, "--artifact", artifact];
  const who = ["--actor", "pat@example.com"];
  const said = ["--evidence", "plan-shape@1: 0 blocking, 2 advisory, both answered in the plan", "--evidence", `reviewed at ${head}: precedent, class closure, k-step interleavings and the oracle budget each checked against the code`];
  record("pass", [...pass("thoughts/plan.md"), ...said, ...who], { bench: true });
  record("pass-git-identity", [...pass("thoughts/plan.md"), ...said]);
  record("blocking", [...pass("thoughts/plan.md", "WR-1", "BLOCKING"), "--evidence", "two findings open"]);
  record("amended", [...pass("./thoughts/../thoughts/scope.md", "WR-1", "AMENDED"), ...who]);
  record("subdir", [...pass("../thoughts/scope.md"), ...who], { cwd: join(repo, "sub") });
  record("absolute", [...pass(join(repo, "thoughts/scope.md")), ...who], { cwd: plain });
  record("evidence-odd-text", [...pass("thoughts/scope.md"), "--evidence=\u00e9\u4e2d\ud83d\ude00 \"q\" \\ / \u2028 \u007f", "--evidence", "tab\tnewline\nbell\u0007 end", ...who]);
  record("symlinked", [...pass("thoughts/link.md"), ...who]);
  record("unicode-path", [...pass("thoughts/uni \u00e9\u4e2d.md"), ...who]);
  record("not-text", [...pass("thoughts/image.bin"), ...who]);
  record("empty", [...pass("thoughts/empty.md"), ...who]);
  record("too-large", [...pass("thoughts/noise.md"), ...who]);
  record("too-large-bound", [...pass("thoughts/noise.md"), ...who, "--evidence", "diff-rebuild: by hand"]);
  record("artifact-secret", [...pass("thoughts/secret.md"), ...who]);
  record("artifact-secret-blocking", [...pass("thoughts/secret.md", "WR-1", "BLOCKING"), ...who]);
  record("evidence-secret", [...pass("thoughts/scope.md"), "--evidence", "fine", "--evidence", `curl -H 'Authorization: ${SECRET}'`, ...who]);
  record("evidence-too-large", [...pass("thoughts/scope.md"), "--evidence", "x".repeat(16_385), ...who]);
  record("evidence-at-cap", [...pass("thoughts/scope.md"), "--evidence", "\u00e9".repeat(8_192), ...who]);
  record("file-outside-git", [...pass("note.md"), ...who], { cwd: plain });
  record("file-no-identity", pass("note.md"), { cwd: plain });
  record("file-unhosted", [...pass("n.md"), ...who], { cwd: nohost });
  record("file-in-git-dir", [...pass(".git/HEAD"), ...who]);
  record("untracked", [...pass("sub/untracked.md"), ...who]);
  record("dirty", [...pass("notes/wt.md"), ...who], { cwd: join(root, "wt-dirty") });
  record("detached", [...pass("n.md"), ...who], { cwd: detached });
  record("unreachable-origin", [...pass("n.md"), ...who], { cwd: unpushed });
  record("origin-tip", [...pass("n.md"), ...who], { cwd: lsTip });
  record("origin-tip-ahead", [...pass("n.md"), ...who], { cwd: lsBehind });
  record("origin-tip-foreign", [...pass("n.md"), ...who], { cwd: lsNone });
  record("missing-file", [...pass("nope.md"), ...who]);
  record("bad-gate", ["Plan_Review", ...pass("thoughts/scope.md").slice(1), ...who]);
  record("bad-issue", [...pass("thoughts/scope.md", "wr-1"), ...who]);
  record("zero-issue", [...pass("thoughts/scope.md", "WR-0"), ...who]);
  record("bad-verdict", [...pass("thoughts/scope.md", "WR-1", "OK"), ...who]);
  record("blank-actor", [...pass("thoughts/scope.md"), "--actor", "  "]);
  record("long-actor", [...pass("thoughts/scope.md"), "--actor", "a".repeat(257)]);
  record("handle-actor", [...pass("thoughts/scope.md"), "--actor", "@pat"]);
  record("no-flags", []);
  record("no-artifact", ["plan-review", "--issue", "WR-1", "--verdict", "PASS"]);
  record("no-login", [...pass("thoughts/scope.md"), ...who], { env: { ...env, HOME: noLogin } });
  for (const k of ["WR-2", "WR-3", "WR-4", "WR-422", "WR-500"]) record(k, [...pass("thoughts/scope.md", k), ...who]);

  const unported: Case[] = [];
  const un = (name: string, argv: string[], over: Partial<Case> = {}) => unported.push({ name, argv: ["gate", ...argv], env, cwd: repo, ...over });
  for (const k of Object.keys(store).filter((x) => x.startsWith("UN-"))) un(`un-${k}`, ["check", "--issue", k, "--gates", "plan-review"]);
  for (const g of ["final-gates", "user-impact", "revert-path", "zero-downtime", "e2e", "rollback-rehearsal", "door-signoff", "bleed-reducing", "remediate", "deployed", "first-contact", "parity", "define-future"]) un(`un-gate-${g}`, ["check", "--issue", "ABC-7", "--gates", `plan-review,${g}`]);
  for (const f of [["--unlock", "merge"], ["--profile", "spine"], ["--burden", "x", "--base", "main"], ["--asks"], ["--dry-run"], ["--expect", "x"], ["--doctrine", "d.md"], ["--nope"], ["--help"], ["--json"]]) un(`un-flag${f[0]}`, ["check", "--issue", "ABC-7", "--gates", "plan-review", ...f]);
  for (const f of [["--log", "x"], ["--mandate", "x"], ["--impact", "U1"], ["--authorized", "Pat asked"], ["--review-report", "x"], ["--doctrine", "x"], ["--rubric", "x"], ["--actor", "session:abc"], ["--actor", "subagent:x"]]) un(`un-record${f[0]}-${f[1]}`, ["record", ...pass("thoughts/scope.md"), ...f]);
  un("un-record-skipped", ["record", ...pass("thoughts/scope.md", "WR-1", "SKIPPED"), ...who]);
  un("un-record-door", ["record", "door-signoff", ...pass("thoughts/scope.md").slice(1), ...who]);
  un("un-record-session", ["record", ...pass("thoughts/scope.md"), ...who], { env: { ...env, CLAUDE_CODE_SESSION_ID: "0f1e" } });
  un("un-skip", ["skip", "plan-review"]);
  un("un-bare", []);
  un("un-policy-tree", ["check", "--issue", "ABC-7", "--gates", "plan-review"], { env: { ...env, HOME: homeWith("home-tree", JSON.stringify({ url: gateway, token: LOGIN })) } });
  mkdirSync(join(root, "home-tree", ".eris", "doctrine", ORG), { recursive: true });

  return {
    cases,
    unported,
    posts,
    requests,
    stop: async () => {
      await server.stop(true);
    },
  };
}
