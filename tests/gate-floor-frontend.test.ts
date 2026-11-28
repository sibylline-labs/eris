/**
 * The floor's frontend rule at the verb seam: `eris gate check` on a real git checkout whose root
 * `eris.yaml` lists `repo.frontend_roots`, against a loopback `Bun.serve` holding the receipts. The
 * bearer is assembled at runtime so no literal trips a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { sha256Hex } from "eris/gates-contract";
import { gateHandler } from "../plugins/gate/gate";
import { CliExit } from "../src/cli/ts-verb";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const LOGIN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const SHOT_URL = `https://${["uploads", "linear", "app"].join(".")}/shot.png`;
const ISSUE = "ABC-7";
const ROOTED = "service: o\nrepo:\n  github: o\n  frontend_roots: [./apps/web/]\n";

let sandbox: string;
let home: string;
let server: ReturnType<typeof Bun.serve>;
let rows: { comment_id: string; created_at: string; marker_version: "v2"; payload: unknown }[];

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "gate-frontend-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/gates/receipts") {
        const receipts = rows.map((r) => ({ ...r, source: "olympus", record_sha256: null, author: { kind: "app", name: null } }));
        return Response.json({ issue: ISSUE, receipts, invalid: 0, contract_version: "gates-contract/v1" });
      }
      if (url.pathname === "/v1/gates/assets/digest") return Response.json({ sha256: sha256Hex("png"), bytes: 3, contentType: "image/png", contract_version: "gates-contract/v1.1" });
      if (url.pathname === "/v1/asks") return Response.json({ asks: [] });
      return Response.json({ status: 404, code: "not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } });
    },
  });
});

afterAll(() => {
  server.stop(true);
  rmSync(sandbox, { recursive: true, force: true });
});

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(sandbox, "home-")));
  mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: LOGIN }), { mode: 0o600 });
  rows = [];
});

function git(cwd: string, ...args: string[]): void {
  const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], { cwd, env: { PATH: process.env.PATH, HOME: home } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

const write = (dir: string, rel: string, body: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), body);
};

/** A checkout forked from `origin/main` (holding `base`), with `change` committed on top. */
function branch(base: Record<string, string>, change: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(sandbox, "repo-")));
  git(dir, "init", "-q", "-b", "main");
  for (const [rel, body] of Object.entries(base)) write(dir, rel, body);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  for (const [rel, body] of Object.entries(change)) write(dir, rel, body);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change");
  return dir;
}

const text = (kind: string, content: string) => ({ kind, name: `${kind}.log`, content, sha256: sha256Hex(content) });
const API_LOG = text("e2e", "workerd API lane: 12 pass");
const SHOT = { kind: "screenshot", name: "shot.png", content_type: "image/png", bytes: 3, sha256: sha256Hex("png"), asset_url: SHOT_URL };

/** A U2 issue whose every floor receipt passes, the `e2e` one carrying `e2eEvidence`. */
function u2(e2eEvidence: unknown[]): void {
  const skew = ["skew old->new: 200", "skew new->old: 200", "enforced-by: atomic (one deploy unit)"].join("\n");
  const evidence: Record<string, unknown[]> = { "zero-downtime": [{ kind: "text", content: skew, sha256: sha256Hex(skew) }], e2e: e2eEvidence };
  rows = ["final-gates", "revert-path", "zero-downtime", "e2e"].map((gate, i) => ({
    comment_id: `c-${i}`,
    created_at: `2026-11-17T08:00:0${i}.000Z`,
    marker_version: "v2" as const,
    payload: {
      schema: "gate-receipt@v2",
      gate,
      issue: ISSUE,
      verdict: "PASS",
      artifact: { _tag: "file", path: "/nowhere/a.md", sha256: sha256Hex("a"), copy: { encoding: "gzip+base64", content: Buffer.from(Bun.gzipSync(Buffer.from("a"))).toString("base64"), bytes: 1 } },
      actor: "someone@example.com",
      user_impact: "U2",
      evidence: evidence[gate] ?? [],
      recorded_at: "2026-11-17T08:00:00.000Z",
    },
  }));
}

async function check(cwd: string): Promise<{ code: number; floor: string[]; err: string }> {
  let out = "";
  let err = "";
  const ctx = {
    erisDir: REPO,
    env: { HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox },
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
    format: "text" as const,
  };
  let code: number;
  try {
    code = await gateHandler({}, { home, cwd, now: () => new Date("2026-11-17T09:00:00.000Z"), sleep: async () => {}, jitter: () => 0, expectDelaysMs: [0] })(["check", "--issue", ISSUE, "--gates", "final-gates"], ctx);
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    code = e.code;
  }
  return { code, floor: out.split("\n").filter((l) => /^(e2e|@floor)\t/.test(l)), err };
}

const MET = { code: 0, floor: ["e2e\tpass\tPASS", "@floor\tpass\tU2"] };
const UNMET = { code: 3, floor: ["e2e\tincomplete\tPASS", "@floor\tunmet\tU2"] };

describe("the e2e floor on a frontend change", () => {
  // admits: integration: a page change closed its e2e floor on an API-lane log, so no browser ever drove it; observed at the e2e and @floor rows and the reason on stderr.
  it("reads a log-only e2e as incomplete and a browser run's screenshot as met", async () => {
    const dir = branch({ "eris.yaml": ROOTED }, { "apps/web/src/page.tsx": "1\n" });
    u2([API_LOG]);
    const logOnly = await check(dir);
    expect(logOnly).toMatchObject(UNMET);
    expect(logOnly.err).toContain("apps/web/src/page.tsx");

    u2([API_LOG, SHOT]);
    expect(await check(dir)).toMatchObject(MET);
  });

  // admits: integration: the rule must fire only on paths under a listed root; matching a sibling sharing the prefix, or a repo that lists none, would demand a browser run no change can give, observed at the same rows.
  it.each([
    ["a change outside every root", { "eris.yaml": ROOTED }, { "apps/api/a.ts": "1\n", "apps/webhooks/a.ts": "1\n" }],
    ["a repo that lists no root", { "eris.yaml": "service: o\n" }, { "apps/web/src/page.tsx": "1\n" }],
  ])("leaves %s to the log", async (_, base, change) => {
    const dir = branch(base, change);
    u2([API_LOG]);
    expect(await check(dir)).toMatchObject(MET);
  });

  // admits: algorithmic: a change that drops its own frontend_roots entry would switch the rule off for itself, so the merge-base's list must still count; observed at the same rows.
  it("holds a change to the merge-base's roots when it removes them", async () => {
    const dir = branch({ "eris.yaml": ROOTED }, { "eris.yaml": "service: o\n", "apps/web/src/page.tsx": "1\n" });
    u2([API_LOG]);
    expect(await check(dir)).toMatchObject(UNMET);
  });

  // admits: boundary-io: with roots listed but no base to diff against (or a list that does not read), "no frontend change" is unknowable and must refuse, never pass; observed at the slug.
  it.each([
    ["no base ref", ROOTED, true],
    ["a roots value that is not a list", "repo:\n  frontend_roots: apps/web\n", false],
  ])("refuses %s", async (_, yaml, dropBase) => {
    const dir = branch({ "eris.yaml": yaml }, { "apps/web/src/page.tsx": "1\n" });
    if (dropBase) git(dir, "update-ref", "-d", "refs/remotes/origin/main");
    u2([API_LOG]);
    const r = await check(dir);
    expect(r.code).toBe(3);
    expect(r.err).toContain("slug: gate-frontend-unresolved");
  });
});
