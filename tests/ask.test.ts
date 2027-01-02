/**
 * `eris ask`: create, wait, list, withdraw. The CLI
 * seam (`runAsk`) runs against `FakeAsks` (the round trip: ask → answer →
 * wait) and against the loopback asks service (tests/helpers/asks-gateway.ts), whose
 * recorded requests are the assertion surface for what reaches the service.
 */

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { succeed } from "eris/gates-contract";
import { resolveActor } from "../plugins/gate/actor";
import { liveGit } from "../plugins/gate/git";
import { CliExit, type RunResult, type VerbContext } from "../src/cli/gateway";
import { runAsk, type AskDeps } from "../plugins/ask/ask";
import { ASK_ROWS } from "../plugins/ask/index";
import { makeFakeAsks, type FakeAsks } from "./helpers/fake-asks";
import { ASKS_DASH_ORIGIN, answerAsk, asksGatewayAnswer, holdAsk, asksGatewayState, timeoutSweep, type AsksGatewayState } from "./helpers/asks-gateway";
import { startRegistry, type Registry } from "./helpers/loopback";

/** The tracker host an envelope URL must name; `acme` is no real workspace. */
const TRACKER = "https://linear.app";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const dirs: string[] = [];
const registries: Registry[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const r of registries.splice(0)) await r.close();
});

function home(): string {
  const d = mkdtempSync(join(tmpdir(), "eris-ask-"));
  dirs.push(d);
  return d;
}

/** The build's asker (`plugins/index.ts`) and no pulled policy: the doctrine file comes from `AskDeps`. */
const NO_TREE = {
  resolveActor: async (ctx: VerbContext, req: { readonly flag?: string | undefined; readonly cwd: string }) => resolveActor({ flag: req.flag, g: liveGit(ctx.env), cwd: req.cwd }),
  pulled: async () => succeed(null),
};

interface Run {
  readonly rc: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function cli(args: string[], deps: AskDeps = {}, env: Record<string, string> = {}, format: "text" | "json" = "text"): Promise<Run> {
  let stdout = "";
  let stderr = "";
  const h = env.HOME ?? home();
  const ctx = {
    erisDir: REPO,
    env: { PATH: process.env.PATH, HOME: h, ERIS_YAKS_TOKEN: "tok_live", ...env },
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
    format,
  };
  let rc: number;
  try {
    rc = await runAsk(args, ctx, NO_TREE, { cwd: h, pollMs: 1, doctrineFile: join(h, "doctrine.md"), ...deps });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr };
}

/** The doctrine file `cli` hands `runAsk` (the seam a seeded org's tree fills in production). */
function writeDoctrine(h: string, body: string): void {
  mkdirSync(h, { recursive: true });
  writeFileSync(join(h, "doctrine.md"), body);
}

const ACTOR = ["--actor", "op@example.test"];

async function onFake(f: FakeAsks, args: string[]): Promise<Run> {
  return cli([...args], { layer: f.layer });
}

async function loopback(): Promise<{ state: AsksGatewayState; reg: Registry; env: Record<string, string> }> {
  const state = asksGatewayState("tok_live");
  const reg = await startRegistry(asksGatewayAnswer(state));
  registries.push(reg);
  return { state, reg, env: { ERIS_YAKS_URL: reg.url } };
}

describe("eris ask on FakeAsks", () => {
  // admits: the round trip across the create, store-answer and wait seams; wire and state behaviour no checker sees
  it("ask → answer → wait round-trips: wait exits 0 with the chosen option", async () => {
    const f = makeFakeAsks();
    const asked = await onFake(f, ["Re-sync the role on sign-in?", "--issue", "ABC-1", "--option", "yes", "--option", "no", "--recommend", "yes", "--blocking", "--door", "one-way", ...ACTOR]);
    expect(asked.rc).toBe(0);
    const id = asked.stdout.trim();
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(f.asks()[0]).toMatchObject({
      id,
      blocking: true,
      door: "one-way",
      options: [
        { id: "yes", label: "yes" },
        { id: "no", label: "no" },
      ],
      free_text: false,
      recommend: "yes",
      binds: { issue: "ABC-1" },
      state: "open",
    });
    Effect.runSync(f.answer(id, { option: "no", by: "@ana", at: "2026-11-02T18:00:00.000Z", via: "slack" }));
    const waited = await onFake(f, ["wait", id]);
    expect(waited).toMatchObject({ rc: 0, stdout: "no\n" });
  });

  // admits: wait returning before an answer exists (or never polling again); a loop over time, runtime only
  it("wait blocks while the ask is open and returns once it is answered", async () => {
    const f = makeFakeAsks();
    const id = (await onFake(f, ["Free text?", "--issue", "ABC-1", ...ACTOR])).stdout.trim();
    const waiting = onFake(f, ["wait", id]);
    await Bun.sleep(20);
    expect(f.asks()[0]?.state).toBe("open");
    Effect.runSync(f.answer(id, { text: "ship it after the migration", by: "@ana", at: "2026-11-02T18:00:00.000Z", via: "slack" }));
    expect(await waiting).toMatchObject({ rc: 0, stdout: "ship it after the migration\n" });
  });

  // admits: a closed-unanswered ask read as an answer (exit 0) by a loop; exit mapping, runtime only
  it("wait on a withdrawn ask exits 3 ask-closed", async () => {
    const f = makeFakeAsks();
    const a = (await onFake(f, ["q1", "--issue", "ABC-1", ...ACTOR])).stdout.trim();
    expect((await onFake(f, ["withdraw", a])).rc).toBe(0);
    const r = await onFake(f, ["wait", a]);
    expect(r.rc).toBe(3);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("slug: ask-closed");
  });

  // admits: a timed-out wait answering or closing the ask; Hera's timeout class mapping, runtime only
  it("wait --timeout on an open ask exits 124 and leaves it open", async () => {
    const f = makeFakeAsks();
    const id = (await onFake(f, ["q", "--issue", "ABC-1", ...ACTOR])).stdout.trim();
    let t = 0;
    const r = await cli(["wait", id, "--timeout", "1s"], { layer: f.layer, now: () => new Date((t += 400)) });
    expect(r.rc).toBe(124);
    expect(r.stderr).toContain("slug: ask-wait-timeout");
    expect(f.asks()[0]?.state).toBe("open");
  });

  // admits: the row shape loops parse (id first, tab-separated); text output, no schema holds it
  it("list prints one tab-separated row per ask; --open and --issue filter", async () => {
    const f = makeFakeAsks();
    const a = (await onFake(f, ["Ship?", "--issue", "ABC-1", "--option", "y", "--option", "n", "--blocking", "--pr", "12", ...ACTOR])).stdout.trim();
    const b = (await onFake(f, ["Other?", "--issue", "ABC-2", ...ACTOR])).stdout.trim();
    Effect.runSync(f.answer(b, { text: "fine", by: "@ana", at: "2026-11-02T18:00:00.000Z", via: "slack" }));
    expect((await onFake(f, ["list"])).stdout).toBe(`${a}\topen\tblocking\ttwo-way\tABC-1#12\t-\tShip?\n${b}\tanswered\t-\ttwo-way\tABC-2\tfine\tOther?\n`);
    expect((await onFake(f, ["list", "--open"])).stdout.split("\n").filter(Boolean).map((l) => l.split("\t")[0])).toEqual([a]);
    expect((await onFake(f, ["list", "--issue", "ABC-2"])).stdout.split("\t")[0]).toBe(b);
  });

  // admits: a repeated withdraw reported as success; status mapping through the CLI edge
  it("withdraw twice: the second exits 3 ask-closed", async () => {
    const f = makeFakeAsks();
    const id = (await onFake(f, ["q", "--issue", "ABC-1", ...ACTOR])).stdout.trim();
    expect(await onFake(f, ["withdraw", id])).toMatchObject({ rc: 0, stdout: `${id}\n` });
    const again = await onFake(f, ["withdraw", id]);
    expect(again.rc).toBe(3);
    expect(again.stderr).toContain("slug: ask-closed");
  });
});

describe("eris ask refuses bad arguments before any request (exit 2)", () => {
  const cases: [string, string[], string][] = [
    ["no question", ["--issue", "ABC-1"], "expected a non-empty <question>"],
    ["no issue", ["q"], "binds,issue (Filter: expected LinearIdentifier"],
    ["one option", ["q", "--issue", "ABC-1", "--option", "a"], "expected no --option (free text) or at least two"],
    ["recommend off the options", ["q", "--issue", "ABC-1", "--option", "a", "--option", "b", "--recommend", "c"], "expected --recommend to name one of the --option ids"],
    ["bad door", ["q", "--issue", "ABC-1", "--door", "sideways"], 'expected "one-way" | "two-way"'],
    ["bad pr", ["q", "--issue", "ABC-1", "--pr", "12a"], "binds,pr"],
    ["wait without id", ["wait"], "expected <id>"],
    ["bad timeout", ["wait", "ask_1", "--timeout", "5"], "expected --timeout as <n>s, <n>m or <n>h"],
    ["withdraw without id", ["withdraw"], "expected <id>"],
    ["blank question", ["", "--issue", "ABC-1"], "expected a non-empty <question>"],
    ["issue not a Linear key", ["q", "--issue", "abc1"], "binds,issue"],
    ["option id with a space", ["q", "--issue", "ABC-1", "--option", "Ship now", "--option", "b"], "options,0,id"],
    ["duplicate option ids", ["q", "--issue", "ABC-1", "--option", "a=One", "--option", "a=Two"], "distinct option ids"],
    ["a plain-http --link", ["q", "--issue", "ABC-1", "--link", "http://example.com/x"], "--link as an https:// URL"],
    ["21 --link (the service takes at most 20)", ["q", "--issue", "ABC-1", ...Array.from({ length: 21 }, (_, i) => ["--link", `https://example.com/${i}`]).flat()], "at most 20 links"],
    ["a plain-http --sign-url", ["q", "--issue", "ABC-1", "--sign-url", "http://dash.example.test/mandate/requests/01JC0000000000000000000009"], "--sign-url as an https:// URL"],
  ];
  for (const [name, args, what] of cases) {
    // admits: an invalid ask reaching the service (or a login read) before refusal; argv validation, no type sees argv
    it(name, async () => {
      const { reg, env, state } = await loopback();
      const r = await cli([...args, ...(args[0] === "wait" || args[0] === "withdraw" ? [] : ACTOR)], {}, env);
      expect(r.rc).toBe(2);
      expect(r.stderr).toContain("slug: ask-usage");
      expect(r.stderr).toContain(what);
      expect(reg.requests).toEqual([]);
      expect(state.asks).toEqual([]);
    });
  }

  // admits: an ask sent unauthenticated or a missing login read as success; credential resolution at runtime
  it("a valid ask with no login exits 3 eris-login-required and sends nothing", async () => {
    const { reg, env } = await loopback();
    const r = await cli(["q", "--issue", "ABC-1", ...ACTOR], {}, { ...env, ERIS_YAKS_TOKEN: "" });
    expect(r.rc).toBe(3);
    expect(r.stderr).toContain("slug: eris-login-required");
    expect(reg.requests).toEqual([]);
  });

  // admits: a token sent to the default host by omission; a request that was not sent is runtime state
  it("ERIS_YAKS_TOKEN with no URL exits 3 yak-url-unresolved and sends nothing", async () => {
    const { reg } = await loopback();
    const r = await cli(["q", "--issue", "ABC-1", ...ACTOR], {}, { ERIS_YAKS_URL: "" });
    expect(r.rc).toBe(3);
    expect(r.stderr).toContain("slug: yak-url-unresolved");
    expect(reg.requests).toEqual([]);
  });
});

describe("eris ask refuses a plain-http login URL off loopback", () => {
  // admits: the bearer sent in cleartext; the capturing fixture is reached as 0.0.0.0, so on unfixed code it records the request and its token.
  it("http://0.0.0.0:<port> exits 3 login-url-refused and the fixture receives nothing", async () => {
    const { reg } = await loopback();
    const r = await cli(["list", "--issue", "ABC-1"], {}, { ERIS_YAKS_URL: reg.url.replace("127.0.0.1", "0.0.0.0") });
    expect([r.rc, /^slug: (\S+)$/m.exec(r.stderr)?.[1]]).toEqual([3, "login-url-refused"]);
    expect(r.stderr).not.toContain("tok_live");
    expect(reg.requests).toEqual([]);
  });

  // admits: boundary-io: a cleartext non-loopback login URL must be refused before a connection carries the bearer.
  it("http://example.com exits 3 login-url-refused", async () => {
    const r = await cli(["q", "--issue", "ABC-1", ...ACTOR], {}, { ERIS_YAKS_URL: "http://example.com" });
    expect([r.rc, /^slug: (\S+)$/m.exec(r.stderr)?.[1], r.stdout]).toEqual([3, "login-url-refused", ""]);
  });
});

describe("eris ask through the asks API (loopback)", () => {
  // admits: --note dropped on the way to the service (the withdrawal reply then loses the quoted answer), or a bare withdraw changing shape
  it("withdraw POSTs {note} with --note and {} without, under the login bearer", async () => {
    const { state, reg, env } = await loopback();
    const id1 = (await cli(["First?", "--issue", "ABC-7", "--option", "y", "--option", "n", ...ACTOR], {}, env)).stdout.trim();
    const id2 = (await cli(["Second?", "--issue", "ABC-7", "--option", "y", "--option", "n", ...ACTOR], {}, env)).stdout.trim();
    reg.requests.length = 0;
    expect((await cli(["withdraw", id1, "--note", "Answered in chat: y.\nSecond line."], {}, env)).rc).toBe(0);
    expect((await cli(["withdraw", id2], {}, env)).rc).toBe(0);
    expect(reg.requests.map((q) => [q.method, q.path, q.authorization, JSON.parse(q.body)])).toEqual([
      ["POST", `/v1/asks/${id1}/withdraw`, "Bearer tok_live", { note: "Answered in chat: y.\nSecond line." }],
      ["POST", `/v1/asks/${id2}/withdraw`, "Bearer tok_live", {}],
    ]);
    expect(state.asks.map((a) => a.state)).toEqual(["withdrawn", "withdrawn"]);
  });

  // admits: an empty or oversized --note sent to the service, where it would be a 400 after the ask was named in a log
  it.each([["an empty --note", ["--note", ""]], ["a --note past 2000 characters", ["--note", "x".repeat(2001)]]])("withdraw with %s is refused before anything is sent", async (_, flag) => {
    const { reg, env } = await loopback();
    const id = (await cli(["Q?", "--issue", "ABC-7", "--option", "y", "--option", "n", ...ACTOR], {}, env)).stdout.trim();
    reg.requests.length = 0;
    const r = await cli(["withdraw", id, ...flag], {}, env);
    expect(r.rc).not.toBe(0);
    expect(reg.requests).toEqual([]);
  });

  // admits: the wire body the service receives (keys, bearer, asker, binds.pr as a number); the contract lives in another repo
  it("create POSTs the ask@1 body under the login bearer, with the asker chain, and prints the id", async () => {
    const { state, reg, env } = await loopback();
    const r = await cli(["Ship?", "--issue", "ABC-7", "--option", "y=Yes, ship", "--option", "n", "--recommend", "y", "--blocking", "--door", "one-way", "--pr", "42", ...ACTOR], {}, env);
    expect(r.rc).toBe(0);
    const [post] = reg.requests;
    expect([post?.method, post?.path, post?.authorization]).toEqual(["POST", "/v1/asks", "Bearer tok_live"]);
    expect(JSON.parse(post!.body)).toEqual({
      question: "Ship?",
      options: [
        { id: "y", label: "Yes, ship" },
        { id: "n", label: "n" },
      ],
      free_text: false,
      recommend: "y",
      blocking: true,
      door: "one-way",
      binds: { issue: "ABC-7", pr: 42 },
      asker: [{ kind: "human", name: "op@example.test" }],
      context_links: [],
      session: { key: "op@example.test", budget: 5 },
    });
    expect(state.asks[0]?.asker).toEqual([
      { kind: "human", name: "op@example.test" },
      { kind: "user", name: "ana" },
    ]);
    expect(r.stdout).toBe(`${state.asks[0]?.id}\n`);
    expect(r.stderr).toContain("asked on ABC-7 (blocking, one-way)");
  });

  // admits: boundary-io: --link and --sign-url must reach the service's create body as context_links and sign_url, and come back on the record
  it("create sends --link as context_links and --sign-url as sign_url, and the record keeps them", async () => {
    const { state, reg, env } = await loopback();
    const sign = `${ASKS_DASH_ORIGIN}/mandate/requests/01JC0000000000000000000009`;
    const links = ["https://github.com/o/r/pull/42/files", `${TRACKER}/acme/issue/ABC-7`];
    const r = await cli(["Merge?", "--issue", "ABC-7", "--option", "approve=Approve", "--option", "deny=Deny", "--link", links[0]!, "--link", links[1]!, "--sign-url", sign, ...ACTOR], {}, env);
    expect(r.rc).toBe(0);
    const body = JSON.parse(reg.requests[0]!.body);
    expect([body.context_links, body.sign_url]).toEqual([links, sign]);
    expect([state.asks[0]?.context_links, state.asks[0]?.sign_url]).toEqual([links, sign]);
  });

  // admits: boundary-io: a sign_url the service refuses (another origin) must fail the create (exit 3), not pass silently
  it("a --sign-url off the Dash origin is refused by the service and exits 3", async () => {
    const { state, env } = await loopback();
    const r = await cli(["Merge?", "--issue", "ABC-7", "--option", "a", "--option", "b", "--sign-url", "https://evil.example/mandate/requests/01JC0000000000000000000009", ...ACTOR], {}, env);
    expect(r.rc).toBe(3);
    expect(state.asks).toEqual([]);
  });

  /** A checkout whose `origin` is `url` (a bare `git init`: no commits needed to read a remote). */
  function checkout(url?: string): string {
    const d = home();
    Bun.spawnSync(["git", "init", "-q", d]);
    if (url !== undefined) Bun.spawnSync(["git", "-C", d, "remote", "add", "origin", url]);
    return d;
  }

  // admits: binds.repo missing from the body (a session subscribed to gh:pr:<repo>#<n> never sees its ask), sent without --pr, sent mixed-case (the service refuses the whole create), or sent for a non-GitHub origin; runtime git read.
  it.each([
    ["a github origin with --pr sends the lowercased repo", "git@github.com:Acme/App.git", ["--pr", "42"], { issue: "ABC-7", pr: 42, repo: "acme/app" }],
    ["no --pr sends no repo", "git@github.com:acme/app.git", [], { issue: "ABC-7" }],
    ["an origin whose slug is outside the repo grammar sends no repo", "git@github.com:Some_Owner/repo.git", ["--pr", "42"], { issue: "ABC-7", pr: 42 }],
    ["no origin sends no repo", undefined, ["--pr", "42"], { issue: "ABC-7", pr: 42 }],
  ] as const)("create: %s", async (_name, origin, extra, binds) => {
    const { reg, env } = await loopback();
    const r = await cli(["Ship?", "--issue", "ABC-7", ...extra, ...ACTOR], { cwd: checkout(origin) }, env);
    expect(r.rc).toBe(0);
    expect(JSON.parse(reg.requests[0]!.body).binds).toEqual(binds);
  });

  // admits: the read routes and query keys the client sends; wire shape, runtime only
  it("wait polls GET /v1/asks/<id> until answered; list sends its filters as query params", async () => {
    const { state, reg, env } = await loopback();
    const id = (await cli(["q", "--issue", "ABC-7", ...ACTOR], {}, env)).stdout.trim();
    const waiting = cli(["wait", id], {}, env);
    await Bun.sleep(20);
    state.asks[0]!.state = "answered";
    state.asks[0]!.answer = { text: "go", by: "ana", at: "2026-11-02T18:00:00.000Z", via: "slack" };
    expect(await waiting).toMatchObject({ rc: 0, stdout: "go\n" });
    expect(reg.requests.filter((q) => q.method === "GET").every((q) => q.path === `/v1/asks/${id}`)).toBe(true);
    await cli(["list", "--open", "--issue", "ABC-7"], {}, env);
    expect(reg.requests.at(-1)?.path).toBe("/v1/asks?issue=ABC-7&state=open&limit=100");
  });

  // admits: a lost create printing an id or being retried (a duplicate ask to the operator); runtime failure path
  it("an unreachable API on create exits 3 asks-store-unreachable with no id on stdout", async () => {
    const { state, env } = await loopback();
    state.fail = { status: 503, code: "asks_unavailable" };
    const r = await cli(["q", "--issue", "ABC-7", ...ACTOR], {}, env);
    expect(r.rc).toBe(3);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("slug: asks-store-unreachable");
    expect(r.stderr).toContain("eris ask list --issue");
  });
});

describe("eris ask on a held ask", () => {
  const HOLD = { by: "@ana", at: "2026-11-02T18:00:00.000Z", via: "slack", reason: "wrong axis\nrethink the cache" };

  // admits: integration: wait on a held ask exits other than 4 or loses the reason
  it("wait exits 4 ask-held with the reason on stdout", async () => {
    const { state, env } = await loopback();
    const id = (await cli(["q", "--issue", "ABC-7", ...ACTOR], {}, env)).stdout.trim();
    holdAsk(state, id, HOLD);
    const r = await cli(["wait", id], {}, env);
    expect({ rc: r.rc, stdout: r.stdout }).toEqual({ rc: 4, stdout: `${HOLD.reason}\n` });
    expect(r.stderr).toContain("slug: ask-held");
    expect(r.stderr).toContain("@ana via slack");
  });

  // admits: integration: show omits the hold reason, in text or JSON
  it("show prints the hold reason, and the record with --output json", async () => {
    const { state, env } = await loopback();
    const id = (await cli(["q", "--issue", "ABC-7", ...ACTOR], {}, env)).stdout.trim();
    holdAsk(state, id, HOLD);
    const text = await cli(["show", id], {}, env);
    expect(text.rc).toBe(0);
    expect(text.stdout).toContain("state\theld\n");
    expect(text.stdout).toContain("hold_reason\twrong axis rethink the cache\n");
    const json = await cli(["show", id], {}, env, "json");
    expect(JSON.parse(json.stdout)).toMatchObject({ id, state: "held", answer: null, hold: HOLD });
  });
});

describe("eris ask create auto-subscribe", () => {
  const IN_SESSION = { CLAUDE_CODE_SESSION_ID: "sess-1" };
  const exit = (code: number, stderr = ""): RunResult => ({ kind: code === 0 ? "ok" : "exit", code, stdout: Buffer.from(""), stderr: Buffer.from(stderr) }) as RunResult;

  // admits: boundary-io: auto-subscribe adds a session-wide filter or replays backlog
  it("subscribes the session to the issue from now, with no filter", async () => {
    const calls: string[][] = [];
    const f = makeFakeAsks();
    const r = await cli(["q", "--issue", "ABC-7", ...ACTOR], { layer: f.layer, eris: async (argv) => (calls.push([...argv]), exit(0)) }, IN_SESSION);
    expect(r.rc).toBe(0);
    expect(calls).toEqual([
      ["bus", "status"],
      ["bus", "subscribe", "--from-now", "linear:issue:ABC-7"],
    ]);
  });

  // admits: boundary-io: a stopped daemon fails the create, stays silent, or gets started
  it("warns with the fix command and still succeeds when no daemon runs", async () => {
    const calls: string[][] = [];
    const f = makeFakeAsks();
    const stopped = async (argv: readonly string[]) => (calls.push([...argv]), exit(3, "ERROR x\nslug: bus-not-running\n"));
    const r = await cli(["q", "--issue", "ABC-7", ...ACTOR], { layer: f.layer, eris: stopped }, IN_SESSION);
    expect({ rc: r.rc, calls }).toEqual({ rc: 0, calls: [["bus", "status"]] });
    expect(r.stdout.trim()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(r.stderr).toContain("bus-not-running");
    expect(r.stderr).toContain("eris bus subscribe --from-now linear:issue:ABC-7");
  });
});

describe("eris ask wait through transient failures", () => {
  // admits: one blip during a long wait read as a closed ask (exit 3); retry policy, runtime only
  it("re-polls through 503s and still returns the answer", async () => {
    const { state, env } = await loopback();
    const id = (await cli(["q", "--issue", "ABC-7", ...ACTOR], {}, env)).stdout.trim();
    state.failNext = { count: 3, status: 503, code: "asks_unavailable" };
    const waiting = cli(["wait", id], {}, env);
    await Bun.sleep(20);
    answerAsk(state, id, { text: "go", by: "ana", at: "2026-11-02T18:00:00.000Z", via: "slack" });
    expect(await waiting).toMatchObject({ rc: 0, stdout: "go\n" });
  });

  // admits: an unreachable store retried forever; the bound, runtime only
  it("gives up after 12 consecutive failures with exit 3 asks-store-unreachable", async () => {
    const { state, reg, env } = await loopback();
    const id = (await cli(["q", "--issue", "ABC-7", ...ACTOR], {}, env)).stdout.trim();
    state.fail = { status: 503, code: "asks_unavailable" };
    const before = reg.requests.length;
    const r = await cli(["wait", id], {}, env);
    expect(r.rc).toBe(3);
    expect(r.stderr).toContain("slug: asks-store-unreachable");
    expect(reg.requests.length - before).toBe(13);
  });

  // admits: the service's 403 human_required read as a forbidden login; status-code mapping, runtime only
  it("a one-way withdraw from a service token exits 3 ask-human-required", async () => {
    const { state, env } = await loopback();
    const id = (await cli(["q", "--issue", "ABC-7", "--door", "one-way", ...ACTOR], {}, env)).stdout.trim();
    state.principal = { kind: "service", name: "ci" };
    const r = await cli(["withdraw", id], {}, env);
    expect(r.rc).toBe(3);
    expect(r.stderr).toContain("slug: ask-human-required");
  });
});

describe("eris ask --help", () => {
  // admits: a flag added to a row without help text; the rows and the help prose are separate artifacts
  it("documents every flag of every subcommand", async () => {
    const r = await cli(["--help"]);
    expect(r.rc).toBe(0);
    const flags = Object.values(ASK_ROWS).flatMap((row) => ("flags" in row ? (row.flags ?? []).map((fl) => fl.name) : []));
    expect(flags.length).toBeGreaterThan(8);
    for (const fl of new Set(flags)) expect(r.stdout).toContain(fl);
  });
});

describe("eris ask doctrine timeout, session budget, de-dup join, and stats", () => {
  const DOCTRINE_24H = "active: bau\n\n## bau\nB\n- b\n\n```yaml\npolicy:\n  ask: { two_way_timeout: 24h, session_budget: 2 }\n```\n";

  // admits: a two-way ask missing its doctrine timeout_hours, or a one-way / no-recommend ask sent with a timeout
  it("sends timeout_hours only for a two-way ask with --recommend; notes on stderr when a timeout is configured but omitted", async () => {
    const { reg, env } = await loopback();
    const h = home();
    writeDoctrine(h, DOCTRINE_24H);
    const twoWay = await cli(
      ["Ship now?", "--issue", "ABC-7", "--option", "y", "--option", "n", "--recommend", "y", ...ACTOR],
      {},
      { ...env, HOME: h },
    );
    expect(twoWay.rc).toBe(0);
    expect(twoWay.stderr).not.toContain("no timeout");
    expect(JSON.parse(reg.requests.at(-1)!.body)).toMatchObject({
      door: "two-way",
      recommend: "y",
      timeout_hours: 24,
      session: { key: "op@example.test", budget: 2 },
    });

    const oneWay = await cli(
      ["Drop table?", "--issue", "ABC-7", "--option", "y", "--option", "n", "--recommend", "y", "--door", "one-way", ...ACTOR],
      {},
      { ...env, HOME: h },
    );
    expect(oneWay.rc).toBe(0);
    expect(oneWay.stderr).toContain("no timeout set");
    expect(oneWay.stderr).toContain("one-way");
    expect(JSON.parse(reg.requests.at(-1)!.body).timeout_hours).toBeUndefined();

    const noRec = await cli(["Which path?", "--issue", "ABC-7", "--actor", "other@example.test"], {}, { ...env, HOME: h });
    expect(noRec.rc).toBe(0);
    expect(noRec.stderr).toContain("no timeout set");
    expect(noRec.stderr).toContain("recommend");
    expect(JSON.parse(reg.requests.at(-1)!.body).timeout_hours).toBeUndefined();
  });

  // admits: integration: policy.ask.digest hourly/daily dropped before POST /v1/asks, or digest: off/absent sent on the wire
  it("sends digest on POST /v1/asks for hourly and daily, and omits it for off or absent", async () => {
    const { reg, env } = await loopback();
    const h = home();

    writeDoctrine(h, "active: bau\n\n## bau\nB\n- b\n\n```yaml\npolicy:\n  ask: { digest: hourly }\n```\n");
    const hourly = await cli(["Check later?", "--issue", "ABC-7", ...ACTOR], {}, { ...env, HOME: h });
    expect(hourly.rc).toBe(0);
    const hourlyBody = JSON.parse(reg.requests.at(-1)!.body) as Record<string, unknown>;
    expect(hourlyBody.digest).toBe("hourly");
    expect(hourlyBody.blocking).toBe(false);

    writeDoctrine(h, "active: bau\n\n## bau\nB\n- b\n\n```yaml\npolicy:\n  ask: { digest: daily }\n```\n");
    const daily = await cli(["Review tomorrow?", "--issue", "ABC-7", ...ACTOR], {}, { ...env, HOME: h });
    expect(daily.rc).toBe(0);
    const dailyBody = JSON.parse(reg.requests.at(-1)!.body) as Record<string, unknown>;
    expect(dailyBody.digest).toBe("daily");

    const blocking = await cli(["Approve deploy?", "--issue", "ABC-7", "--blocking", ...ACTOR], {}, { ...env, HOME: h });
    expect(blocking.rc).toBe(0);
    const blockingBody = JSON.parse(reg.requests.at(-1)!.body) as Record<string, unknown>;
    expect(blockingBody.digest).toBe("daily");
    expect(blockingBody.blocking).toBe(true);

    writeDoctrine(h, "active: bau\n\n## bau\nB\n- b\n\n```yaml\npolicy:\n  ask: { digest: off }\n```\n");
    const off = await cli(["Notify now?", "--issue", "ABC-7", ...ACTOR], {}, { ...env, HOME: h });
    expect(off.rc).toBe(0);
    const offBody = JSON.parse(reg.requests.at(-1)!.body) as Record<string, unknown>;
    expect("digest" in offBody).toBe(false);

    writeDoctrine(h, "active: bau\n\n## bau\nB\n- b\n\n```yaml\npolicy:\n  ask: { session_budget: 5 }\n```\n");
    const absent = await cli(["Default cadence?", "--issue", "ABC-7", ...ACTOR], {}, { ...env, HOME: h });
    expect(absent.rc).toBe(0);
    const absentBody = JSON.parse(reg.requests.at(-1)!.body) as Record<string, unknown>;
    expect("digest" in absentBody).toBe(false);
  });

  // admits: integration: an ask timed by the checkout's policy instead of its issue's runs another scope's timeout and budget; seen on what the build was asked for and what was sent.
  it("reads the timeout from the policy that governs the ask's issue", async () => {
    const { reg, env } = await loopback();
    const h = home();
    writeDoctrine(h, DOCTRINE_24H);
    const asked: Array<string | undefined> = [];
    const defaults = { ...NO_TREE, pulled: async (_ctx: VerbContext, req: { readonly cwd: string; readonly issue?: string | undefined }) => (asked.push(req.issue), succeed({ doctrineFile: join(h, "doctrine.md") })) };
    const ctx = { erisDir: REPO, env: { PATH: process.env.PATH, HOME: h, ERIS_YAKS_TOKEN: "tok_live", ...env }, stdout: { write: () => true }, stderr: { write: () => true }, format: "text" as const };
    expect(await runAsk(["Ship now?", "--issue", "ABC-7", "--option", "y", "--option", "n", "--recommend", "y", ...ACTOR], ctx, defaults, { cwd: h, pollMs: 1 })).toBe(0);
    expect(asked).toEqual(["ABC-7"]);
    expect(JSON.parse(reg.requests.at(-1)!.body).timeout_hours).toBe(24);
  });

  // admits: an invalid doctrine file silently ignored as defaults during eris ask create
  it("an invalid doctrine file fails create with exit 3 doctrine-policy-invalid before sending any request", async () => {
    const { reg, env } = await loopback();
    const h = home();
    writeDoctrine(h, "active: bau\n\n## bau\nB\n```yaml\npolicy:\n  ask: { two_way_timeout: 1h }\n```\n");
    const r = await cli(["Ship?", "--issue", "ABC-7", ...ACTOR], {}, { ...env, HOME: h });
    expect(r.rc).toBe(3);
    expect(r.stderr).toContain("slug: doctrine-policy-invalid");
    expect(reg.requests).toEqual([]);
  });

  // admits: a joined ask printed as a fresh ask, or a timeout sweep not waking wait with the recommendation
  it("a repeat joins the open ask ('joined open ask <id> on <issue> (+N)'), and a timeout sweep answers wait with recommend", async () => {
    const { state, env } = await loopback();
    const h = home();
    writeDoctrine(h, DOCTRINE_24H);
    const first = await cli(
      ["Ship the migration now?", "--issue", "ABC-7", "--option", "now", "--option", "after", "--recommend", "after", ...ACTOR],
      {},
      { ...env, HOME: h },
    );
    const id = first.stdout.trim();
    const joined = await cli(
      ["  ship the migration   NOW?!. ", "--issue", "ABC-7", "--option", "now", "--option", "after", "--recommend", "after", ...ACTOR],
      {},
      { ...env, HOME: h },
    );
    expect(joined.rc).toBe(0);
    expect(joined.stdout).toBe(`${id}\n`);
    expect(joined.stderr).toContain(`joined open ask ${id} on ABC-7 (+1)`);
    timeoutSweep(state, "2026-01-03T00:00:00.000Z");
    const waited = await cli(["wait", id], {}, env);
    expect(waited).toMatchObject({ rc: 0, stdout: "after\n" });
    expect(waited.stderr).toContain("via timeout");
  });

  // admits: a session over its open-ask budget succeeding or failing without listing its open asks
  it("a session over its budget exits 3 ask-budget-exceeded and lists the open asks on stderr", async () => {
    const { env } = await loopback();
    const h = home();
    writeDoctrine(h, "active: bau\n\n## bau\nB\n```yaml\npolicy:\n  ask: { session_budget: 1 }\n```\n");
    const first = await cli(["First question?", "--issue", "ABC-7", ...ACTOR], {}, { ...env, HOME: h });
    expect(first.rc).toBe(0);
    const id1 = first.stdout.trim();
    const over = await cli(["Second question?", "--issue", "ABC-7", ...ACTOR], {}, { ...env, HOME: h });
    expect(over.rc).toBe(3);
    expect(over.stdout).toBe("");
    expect(over.stderr).toContain("slug: ask-budget-exceeded");
    expect(over.stderr).toContain(`${id1} ABC-7 First question?`);
    expect(over.stderr).toContain("eris ask list --open");
  });

  // admits: eris ask stats misformatting per-issue / total TSV rows, breaking --output json, or accepting a >90d window
  it("stats prints tab-separated per-issue and total rows in text mode, the raw metrics body in JSON mode, and bounds --since", async () => {
    const { state, env } = await loopback();
    const h = home();
    writeDoctrine(h, DOCTRINE_24H);
    const a1 = (
      await cli(
        ["One?", "--issue", "ABC-7", "--option", "y", "--option", "n", "--recommend", "y", ...ACTOR],
        {},
        { ...env, HOME: h },
      )
    ).stdout.trim();
    await cli(["  one?! ", "--issue", "ABC-7", "--option", "y", "--option", "n", "--recommend", "y", ...ACTOR], {}, { ...env, HOME: h });
    const a2 = (await cli(["Two?", "--issue", "ABC-8", ...ACTOR], {}, env)).stdout.trim();
    timeoutSweep(state, "2026-01-02T00:00:01.000Z");
    await cli(["withdraw", a2], {}, env);

    const now = () => new Date("2026-01-08T00:00:00.000Z");
    const txt = await cli(["stats", "--since", "7d"], { now }, env);
    expect(txt.rc).toBe(0);
    expect(txt.stdout).toBe("ABC-7\t1\t+1\t0\t1\t0\t24h\t24h\t1\t0\nABC-8\t1\t+0\t0\t0\t1\t-\t-\t0\t0\ntotal\t2\t+1\t0\t1\t1\t24h\t24h\t1\t0\n");

    const j = await cli(["stats", "--since", "24h"], { now }, env, "json");
    expect(j.rc).toBe(0);
    const parsed = JSON.parse(j.stdout);
    expect(parsed.since).toBe("2026-01-07T00:00:00.000Z");
    expect(parsed.totals.asked).toBe(0);

    const bad = await cli(["stats", "--since", "91d"], { now }, env);
    expect(bad.rc).toBe(2);
    expect(bad.stderr).toContain("slug: ask-usage");
    expect(a1).not.toBe("");
  });
});
