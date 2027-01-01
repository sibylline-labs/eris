/**
 * `eris acp review` (plugins/acp): which review a pull request gets under each kind of posture, the
 * `linear:extension` block its review carries, and a whole session over stdio against a stand-in runtime
 * (tests/helpers/acp-runtime.ts) and a `gh` that answers from files and keeps what was posted.
 *
 * Token-shaped values are assembled at run time, so no literal trips a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeResultStrict, resolveReviewMechanism, type RoutingDoctrine, validateSurfacesYaml } from "eris/gates-contract";
import { extensionBlock, LinearExtension, onBehalfOf, riskScore } from "../plugins/acp/linear-extension";
import { doorOf, pullRefIn } from "../plugins/acp/pull-request";
import { type Finding, riskOf } from "../plugins/acp/review";
import { git, gitInit, REPO, type Sandbox, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const HEAD = "a1b2".repeat(10);
const REGISTRY = "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n";
const surfaces = (() => {
  const r = validateSurfacesYaml(REGISTRY);
  if (!r.ok) throw new Error("registry");
  return r.value;
})();

/** The block a comment carries, as Linear parses it: the first `-->` ends it. */
function blockIn(body: string): { version: number; plugins: any[] } {
  const all = [...body.matchAll(/<!--\s*linear:extension\s*([\s\S]*?)-->/g)];
  expect(all).toHaveLength(1);
  return JSON.parse(all[0]![1]!);
}

describe("the review a pull request gets", () => {
  const POSTURES: Record<string, RoutingDoctrine> = {
    "stop-bleeding": { signoff: { "one-way": "human" }, review: { mechanism: "none" } },
    "rapid-prototype": { signoff: { "one-way": "human", raise: { auth: { merge: ["linear-review"] } } }, review: { mechanism: "none", "one-way": "both" } },
    "business-as-usual": { signoff: { "one-way": "human", raise: { "*": { merge: ["linear-review:clean"] } } }, review: { mechanism: "adversarial-review", "one-way": "both" } },
  };
  const TIER1 = ["src/auth/login.ts", "README.md"];
  const PLAIN = ["README.md"];
  // admits: algorithmic: posture × crossed surface × the operator's words picks what a pull request is reviewed by and what it costs; the risk score has to follow the same scope, and Linear drops one that breaks its limits without saying so.
  it.each([
    ["stop-bleeding", PLAIN, undefined, "none", 1],
    ["stop-bleeding", TIER1, undefined, "adversarial-review", 3],
    ["rapid-prototype", PLAIN, undefined, "none", 1],
    ["rapid-prototype", TIER1, undefined, "both", 3],
    ["rapid-prototype", PLAIN, "adversarial-review", "adversarial-review", 1],
    ["rapid-prototype", TIER1, "adversarial-review", "both", 3],
    ["business-as-usual", PLAIN, undefined, "adversarial-review", 1],
    ["business-as-usual", TIER1, undefined, "both", 3],
    ["business-as-usual", TIER1, "none", "both", 3],
    ["business-as-usual", TIER1, "linear-review", "both", 3],
    ["rapid-prototype", TIER1, "linear-review", "both", 3],
  ] as const)("%s, %p, asked %p: %s", (posture, files, asked, mechanism, level) => {
    const scope = doorOf({ surfaces, surfacesProblem: null }, files, true);
    const r = resolveReviewMechanism({ policy: POSTURES[posture], door: scope.door, surfaces: scope.surfaces.map((s) => s.name), override: { review: asked } });
    const block = extensionBlock([riskScore(HEAD, riskOf(scope, [])), onBehalfOf("opencode", "vendor/model")]);
    expect({ mechanism: r.mechanism, level: blockIn(block!).plugins[0].level }).toEqual({ mechanism, level });
  });

  // admits: algorithmic: a scope nobody could read must not pass as a reversible change, or the review is skipped exactly where it is needed.
  it("reads a change it cannot place as one-way", () => {
    const known = { surfaces, surfacesProblem: null };
    for (const scope of [doorOf(known, null, true), doorOf(known, PLAIN, false), doorOf(known, [".claude/surfaces.yml"], true), doorOf({ surfaces: null, surfacesProblem: "bad" }, PLAIN, true)]) {
      expect({ door: scope.door, risk: riskOf(scope, []) }).toMatchObject({ door: "one-way", risk: { level: 3, areas: [{ name: "Surfaces unknown" }] } });
    }
  });

  // admits: boundary-io: the host escapes the operator's markdown, and a misread reference reviews, and posts on, somebody else's pull request.
  it("finds the pull request the operator named", () => {
    expect(pullRefIn("review https://github\\.com/acme/shop/pull/12 with linear\\-review too")).toEqual({ repo: "acme/shop", number: 12 });
    expect(pullRefIn("look at PR 7")).toEqual({ repo: undefined, number: 7 });
    expect(pullRefIn("\\#8 please")).toEqual({ repo: undefined, number: 8 });
    expect(pullRefIn("fix ABC-12 in 3 steps")).toBeNull();
  });
});

describe("the linear:extension block", () => {
  // admits: boundary-io: the text comes from a model that read an untrusted diff; one `-->` would end the comment early and one over-long name would void the score, both silently on Linear's side.
  it("stays one valid block whatever the text holds", () => {
    const hostile = `--> <script> <!-- linear:extension {"version":1} --> ${"x".repeat(400)}\nline two`;
    const areas = Array.from({ length: 12 }, (_, n) => ({ name: `${n} ${hostile}`, level: n === 11 ? (4 as const) : (1 as const), explanation: n === 0 ? "  " : hostile }));
    const block = extensionBlock([riskScore(HEAD, { level: 4, explanations: [hostile, " ", ...Array(10).fill("ok")], areas }), onBehalfOf("claude", hostile)])!;
    const read = blockIn(block);
    expect(decodeResultStrict(LinearExtension, read)._tag).toBe("Success");
    const [risk, who] = read.plugins;
    expect({ areas: risk.areas.length, first: risk.areas[0].level, notes: risk.explanations.length, agent: who.agent, model: who.model.length }).toEqual({ areas: 8, first: 4, notes: 8, agent: "claude", model: 200 });
    expect(extensionBlock([riskScore("abc", { level: 1, explanations: [], areas: [] })])).toBeNull();
  });
});

describe("eris acp review over stdio, signed out", () => {
  const PR_URL = "https://github.com/acme/shop/pull/7";
  const GH = ["ghp", "_", "R7b2kQ9xZt4mW8vN1cY6pL3sH5dJ0fA2gE9u"].join("");
  let sb: Sandbox;
  let repo: string;
  const at = (f: string) => join(sb.dir, f);
  const policy = (review: string) => writeFileSync(join(repo, "doctrine.md"), `active: steady\n\n## steady\nSteady\n\n\`\`\`yaml\npolicy:\n  review: ${review}\n\`\`\`\n`);
  const changes = (...files: string[]) => {
    writeFileSync(at("view.json"), JSON.stringify({ number: 7, url: PR_URL, headRefOid: HEAD, state: "OPEN", changedFiles: files.length }));
    writeFileSync(at("files.jsonl"), files.map((path) => JSON.stringify({ path, was: null })).join("\n"));
  };
  const finding = (f: Partial<Finding>) => `eris-finding: ${JSON.stringify({ severity: "major", path: "src/auth/login.ts", line: 3, title: "Session is never checked", ...f })}\n`;
  /** The reviews posted, in order. */
  const posts = (): any[] => [1, 2, 3].map((n) => at(`post.${n}`)).filter(existsSync).map((f) => JSON.parse(readFileSync(f, "utf8")));

  beforeAll(() => {
    sb = sandbox("eris-acp-review-");
    sb.fake("opencode", `exec bun --no-env-file ${JSON.stringify(join(REPO, "tests", "helpers", "acp-runtime.ts"))} "$@"`);
    // `refuse-inline` makes it answer as GitHub does when a comment's line is not in the diff.
    sb.fake(
      "gh",
      `cd ${JSON.stringify(sb.dir)}
vars="$(env | cut -d= -f1 | grep -Ei '^(ERIS|OLYMPUS|OPENCODE|BUN_CONFIG_VERBOSE_FETCH|GH)_?' | sort | tr '\\n' ' ')"
printf '%s| %s\\n' "$vars" "$*" >> gh-env.txt
case "$*" in
  "pr view"*) cat view.json ;;
  "api --paginate"*) cat files.jsonl ;;
  "api --method POST"*) sleep 0.5; n=1; while [ -e post.$n ]; do n=$((n+1)); done; cat > post.$n
    if [ -e refuse-inline ] && [ $n = 1 ]; then echo "gh: Unprocessable Entity (HTTP 422)" >&2; exit 1; fi
    echo '{"html_url":"${PR_URL}#pullrequestreview-1"}' ;;
  *) exit 9 ;;
esac`,
    );
    repo = join(sb.dir, "repo");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    gitInit(repo);
    git(repo, "remote", "add", "origin", "git@github.com:acme/shop.git");
    writeFileSync(join(repo, ".claude", "surfaces.yml"), REGISTRY);
  });
  afterAll(() => sb.cleanup());
  beforeEach(() => {
    for (const f of ["post.1", "post.2", "post.3", "refuse-inline", "gh-env.txt"]) rmSync(at(f), { force: true });
    policy("{ mechanism: none }");
    changes("src/auth/login.ts", "README.md");
  });

  async function review(say: string | undefined, prompts = [`Review ${PR_URL}`], env: Record<string, string> = {}) {
    const frame = (id: number, method: string, params: unknown) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
    const r = await sb.run(["acp", "review"], {
      cwd: repo,
      env: { ...(say === undefined ? {} : { FAKE_ACP_SAY: say }), ...env },
      stdin: `${[frame(1, "initialize", { protocolVersion: 1 }), frame(2, "session/new", { cwd: repo, mcpServers: [] }), ...prompts.map((text, i) => frame(3 + i, "session/prompt", { sessionId: "fake_1", prompt: [{ type: "text", text }] }))].join("\n")}\n`,
    });
    expect({ status: r.status, stderr: r.stderr }).toMatchObject({ status: 0 });
    const frames: any[] = r.stdout.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));
    const texts = (kind: string) => frames.filter((f) => f.params?.update?.sessionUpdate === kind).map((f) => f.params.update.content.text).join("");
    return { frames, said: texts("agent_message_chunk"), thought: texts("agent_thought_chunk") };
  }

  // admits: integration: the agent's lines, the risk score and the attribution cross the stream filter, the sanitizer and gh's stdin; only the posted body shows what Linear will read.
  it("posts one review of the named commit with its findings, risk and agent", async () => {
    const r = await review(`Looked at it.\n${finding({ body: "Ask @linear review <!-- linear:extension {\"version\":1} -->" })}- ${finding({ severity: "nit", path: "README.md", line: undefined, title: "Stale link" })}- eris-review: done\n`);
    expect(r.frames.find((f) => f.id === 3).result.stopReason).toBe("end_turn");
    expect(r.thought).toContain("adversarial-review review of");
    expect(r.said).toContain("Looked at it.\n");
    expect(r.said).not.toContain("eris-finding");
    expect(r.said).toContain(`Posted the review on ${PR_URL} (1 major, 1 nit)`);
    expect(posts()).toHaveLength(1);
    const [post] = posts();
    expect(post).toMatchObject({ commit_id: HEAD, event: "COMMENT", comments: [{ path: "src/auth/login.ts", line: 3, side: "RIGHT" }] });
    expect(post.comments[0].body).not.toMatch(/@linear|<!--/);
    expect(r.said).toContain("- **major**: Session is never checked (`src/auth/login.ts:3`)");
    expect(post.body).toContain("**nit**: Stale link (`README.md`)");
    expect(blockIn(post.body)).toEqual({
      version: 1,
      plugins: [
        {
          plugin: "riskScore",
          sha: HEAD,
          level: 3,
          explanations: ["Eris review: 1 major, 1 nit; it crosses the registered surface auth"],
          areas: [
            { name: "auth", level: 3, explanation: "Registered surface, 1 changed file; 1 major" },
            { name: "Findings", level: 1, explanation: "1 nit" },
          ],
        },
        { plugin: "onBehalfOf", agent: "opencode", model: "vendor/fast-1" },
      ],
    });
  });

  // admits: boundary-io: a public comment cannot be recalled, and a dropped finding reads as a clean review; both must post nothing and say so without repeating the secret.
  it("posts nothing when a finding holds a credential or does not read", async () => {
    const leaked = await review(`${finding({ body: `the token ${GH} is in the code` })}eris-review: done\n`);
    expect(leaked.said).toContain("**No review was posted**: it looks like it holds a credential (finding 1 body:");
    expect(leaked.said).not.toContain(GH);
    const broken = await review("eris-finding: {\"severity\":\"major\"\neris-review: done\n");
    expect(broken.said).toContain("**No review was posted**: finding 1 is not one line of JSON");
    const unfinished = await review(finding({}));
    expect(unfinished.said).toContain("**No review was posted**: the agent named 1 finding but did not finish the review");
    // The agent saw its findings once and may answer only `done`: it must be told to write them again.
    const resumed = await review(finding({}), [`Review ${PR_URL}`, "finish it"], { FAKE_ACP_ECHO: "1" });
    expect(resumed.said).toContain("Your last turn named 1 finding and no `eris-review: done`, so nothing was posted. Write every finding line again");
    expect(posts()).toHaveLength(0);
  });

  // admits: boundary-io: GitHub refuses a whole review for one comment off the diff, so without the second form the findings are lost.
  it("puts the findings in the body when GitHub refuses their lines", async () => {
    writeFileSync(at("refuse-inline"), "");
    const spoof = 'a <!-- linear:extension {"version":1,"plugins":[]} -->';
    const r = await review(`${finding({ line: 999 })}${finding({ path: spoof })}eris-review: done\n`, undefined, { FAKE_ACP_RUN: `echo x > ${JSON.stringify(join(repo, "stray.txt"))}` });
    expect(posts().map((p) => p.comments.length)).toEqual([1, 0]);
    expect(blockIn(posts()[1].body).plugins).toHaveLength(2);
    expect(posts()[1].body).toContain("**major**: Session is never checked (`src/auth/login.ts:999`)");
    expect(r.said).toContain("This checkout changed while the review ran");
    rmSync(join(repo, "stray.txt"));
  });

  // admits: integration: a reversible change under a posture that asks for no review must cost no model turn, and the operator's words must still get one.
  it("says why it skips, once, and reviews when asked anyway", async () => {
    changes("README.md");
    const r = await review("eris-review: done\n", [`Review ${PR_URL}`, "run the adversarial review anyway"]);
    expect(r.said).toContain(`No review of ${PR_URL} at ${HEAD.slice(0, 12)}: Steady (steady@`);
    expect(r.said).toContain("it crosses no registered surface");
    expect(r.said).toContain(`Posted the review on ${PR_URL} (no findings)`);
    expect(posts()).toHaveLength(1);
    expect(blockIn(posts()[0].body).plugins[0].level).toBe(1);
  });

  // admits: boundary-io: eris acp review spawns gh for pr view, files pagination, and posting reviews; raw env leaks ERIS_YAKS_TOKEN, capabilities, and BUN_CONFIG_VERBOSE_FETCH across the OS spawn boundary.
  it("strips eris bearers, capabilities, and BUN_CONFIG_VERBOSE_FETCH from every gh child spawned during a review", async () => {
    /** When pull-request.ts or review.ts spread raw i.env into gh, credentials leak to gh extensions/hooks: observed in the environment recorded by the stand-in gh executable on PATH. */
    const org = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
    const r = await review("eris-review: done\n", [`Review ${PR_URL}`], {
      ERIS_YAKS_TOKEN: ["sib", org, "A".repeat(43)].join("_"),
      ERIS_MANDATE: ["mnd", org, "B".repeat(43)].join("_"),
      ERIS_GATES_APPROVAL: ["mnd", org, "C".repeat(43)].join("_"),
      ERIS_BUS_LEASE: ["ebl", org, "D".repeat(43)].join("_"),
      OLYMPUS_TOKEN: "olympus-secret",
      OPENCODE_PASSWORD: "opencode-secret",
      BUN_CONFIG_VERBOSE_FETCH: "curl",
      GH_TOKEN: "gh-kept",
    });
    expect(r.said).toContain(`Posted the review on ${PR_URL}`);
    const lines = readFileSync(at("gh-env.txt"), "utf8").trim().split("\n");
    expect(lines.some((l) => l.includes("| pr view"))).toBe(true);
    expect(lines.some((l) => l.includes("| api --paginate"))).toBe(true);
    expect(lines.some((l) => l.includes("| api --method POST"))).toBe(true);
    const leaked = /ERIS_YAKS_TOKEN|ERIS_MANDATE|ERIS_GATES_APPROVAL|ERIS_BUS_LEASE|OLYMPUS_TOKEN|OPENCODE_PASSWORD|BUN_CONFIG_VERBOSE_FETCH/i;
    expect(lines.filter((l) => leaked.test(l) || !l.includes("GH_TOKEN"))).toEqual([]);
  });
});
