/**
 * The sandbox and the cases the TypeScript and Blood `eris doctrine path|gates|check` are compared on.
 * Every pulled tree is written by eris's own `materialize` over `computeGatesBundleSha`, so the oracle's
 * writer, not this file, decides the bytes on disk. No network: nothing here starts a server.
 */

import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { computeGatesBundleSha, type GatesOrgBundle, type GatesSettings } from "eris/gates-contract";
import { materialize } from "../../../plugins/doctrine/org-tree";

const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const OTHER = "01HZX3K5Q8W2N4R6T8V0Y2B4D7";
const tokenFor = (org: string) => ["sib", org, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const LOGIN = { url: "http://127.0.0.1:9", token: tokenFor(ORG) };

/** A loop prompt of about `size` bytes: headings, bullets, a fence, quotes and non-ASCII, as real ones have. */
function loop(slug: string, size: number): string {
  let out = `---\nname: ${slug}\nruntime: "claude"\n---\n\n# ${slug}\n\nWork the issue you were launched on to a ready PR — nothing else.\n`;
  for (let i = 1; out.length < size; i++) {
    out += `\n## Step ${i}\n\n- Read the issue's *whole* thread before you plan; a comment overrides the description → quote it.\n- Run \`eris gate check --issue "$ISSUE" --profile deep\` and paste its output\tverbatim.\n\n\`\`\`sh\ngit diff --stat origin/main... | tail -n ${i}\nbun test ./tests --bail=${i}\n\`\`\`\n\nIf a step fails twice, stop: record what you saw, not what you "expected", and hand back.\n`;
  }
  return out;
}

const BUNDLE = {
  active: "business-as-usual",
  postures: {
    "rapid-prototype": {
      name: "Rapid prototype",
      bullets: ["Ship small experiments quickly; nothing here reaches customers.", "Prefer a spike over a plan."],
      policy: { profile_default: "spine", gates: { "premise-gate": "off", "plan-review": "lite", research: "off" }, close: { "tpm-report": "off" }, signoff: { "one-way": "human", "two-way": "self" } },
    },
    "business-as-usual": {
      name: "Business as usual",
      bullets: ["Steady delivery, with the full review on anything user-visible.", "One-way doors are signed by a human — always.", "Two-way doors merge on green gates."],
      policy: {
        profile_default: "deep",
        escalate_on: ["one-way-door", "cross-repo-seam", "U2", "U3"],
        gates: { "premise-gate": "lite", "sdk-check": "once-at-end", research: "off", "final-gates": "on" },
        signoff: { "one-way": "human", "two-way": "self", unlock: "on", raise: { "*": { merge: ["adversarial-review:max"] }, auth: { merge: ["security-audit", "adversarial-review:clean"], deploy: ["soak"] } } },
        close: { "tpm-report": "file-only", retro: "off" },
        ceilings: { all: "R2", U3: "R0", "U2:cross-repo-seam": "R1" },
        lifts: { U0: "R2", "U1:cross-repo-seam": "R1" },
        remediate: { on: ["final-gates-fail", "unlock-gate-fail"], loop: "follow-up", runtime: { default: "opencode/vertex", escalate: "claude" }, max_rounds: 3, scope: "findings-only" },
        routing: { runtime: "claude", effort: "high", roles: { review: { runtime: "opencode", model: "vendor/reviewer-large", effort: "max" }, loop: { effort: "medium" } } },
        review: { mechanism: "adversarial-review", "one-way": "both" },
        tpm: { pulse_days: 5, harmonize_days: 2, exempt_labels: ["intake", "archive"], child_stall_minutes: 30 },
        user_impact: { U1: ["revert-path", "e2e"], U2: ["revert-path", "zero-downtime", "e2e"] },
      },
    },
    "lock-in": {
      name: "Lock in",
      bullets: ["Everything gets the deep profile and a human signs every door."],
      policy: { profile_default: "deep", signoff: { "one-way": "human", "two-way": "human", unlock: "off" }, ceilings: { all: "R1", U3: "R0" }, user_impact: { U0: ["revert-path"], U1: ["revert-path", "e2e"], U3: ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"] } },
    },
    "incident-response": { name: "Incident response", bullets: ["Stop the bleed first.", "Write it down after."], policy: { profile_default: "spine", lifts: { U0: "R2", U1: "R2" }, gates: { "plan-review": "once-at-end" } } },
  },
  profiles: {
    spine: ["understand-scope", "premise-gate", "plan-review", "final-gates"],
    deep: { require: ["understand-scope", "premise-gate", "define-future", "sdk-check", "state-machine-gate", "plan-review", "final-gates"] },
    docs: { require: ["final-gates"], forbid: ["sdk-check"] },
  },
  loops: { "one-shot": loop("one-shot", 9_000), "follow-up": loop("follow-up", 6_000), "adversarial-review": loop("adversarial-review", 14_000), "tpm-sweep": loop("tpm-sweep", 11_000), harmonize: loop("harmonize", 5_000) },
} as unknown as GatesOrgBundle;
const SETTINGS: GatesSettings = { skills_repo: "acme/skills", staleness: "soft", ci: { check_profile_in_ci: "on", untracked_prs: "block", bot_allowlist: ["dependabot[bot]", "renovate[bot]"] }, spend_cap_calls: 5000, approval_ttl_seconds: 600 };

const TEAM = "linear:team:0b9f4a52-6c1e-4d8a-9f3b-2a7c5d8e1f60";
const SCOPED = { ...BUNDLE, overrides: { "repo:acme/web": { label: "Web", policy: { gates: { "plan-review": "on" }, profile_default: "docs" } }, [TEAM]: { mode: "complete", active: "lock-in", postures: { "lock-in": BUNDLE.postures["lock-in"]! }, loops: { "follow-up": "# Short\n" } } } } as unknown as GatesOrgBundle;
const FLOORED = { ...BUNDLE, mandated: { gates: { "plan-review": "lite" }, required_gates: ["final-gates"], signoff: { "one-way": "human", unlock: "off" }, user_impact: { U1: ["e2e"] }, ceilings: { U3: "R0" }, forbid_lifts: ["U1"] } } as unknown as GatesOrgBundle;

export interface Case {
  name: string;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  stdin?: string;
  bench?: boolean;
}

const policy = (yaml: string) => `active: a\n\n## a\nA\n- One.\n\n\`\`\`yaml\npolicy:\n${yaml}\n\`\`\`\n`;

/** Policies `check` and `gates` refuse, each on the rule its name says. */
const INVALID: Record<string, string> = {
  "gate-mode": policy("  gates:\n    plan-review: sometimes"),
  "floor-gate-off": policy("  gates:\n    final-gates: off"),
  "gate-name": policy("  gates:\n    Plan Review: on"),
  "u2-floor": policy("  user_impact:\n    U2: [revert-path]"),
  "u3-floor": policy("  user_impact:\n    U3: [revert-path, zero-downtime, e2e]\n    U0: [nope]"),
  "lift-class": policy("  lifts:\n    U2: R2"),
  "lift-rung": policy("  lifts:\n    U0: R0"),
  "u3-ceiling": policy("  ceilings:\n    U3: R2\n    door: R1"),
  waive: policy("  signoff:\n    waive: [e2e]"),
  "empty-raise": policy("  signoff:\n    raise:\n      auth:\n        merge: []"),
  "raise-gate": policy("  signoff:\n    raise:\n      Auth:\n        merge: [plan-review]"),
  "remediate-missing-on": policy("  remediate:\n    max_rounds: 2"),
  "remediate-many": policy("  remediate:\n    on: []\n    loop: Follow Up\n    max_rounds: 9\n    scope: everything\n    runtime:\n      default: gemini"),
  "ask-many": policy("  ask:\n    mode: loud\n    two_way_timeout: 2h\n    digest: weekly\n    session_budget: 21"),
  "tpm-many": policy("  tpm:\n    pulse_days: 0\n    harmonize_days: 1.5\n    exempt_labels: [a, a]\n    child_stall_minutes: soon"),
  "routing-many": policy("  routing:\n    runtime: vim\n    model: 'a b'\n    roles:\n      tpm: claude\n  review:\n    one-way: none"),
  "not-a-map": policy("  - gates"),
  "null-gates": policy("  gates:"),
  "bare-policy": "active: a\n\n## a\nA\npolicy:\n  gates: {}\n",
  "unclosed-fence": "active: a\n\n## a\nA\n\n```yaml\npolicy: {}\n",
  "two-policies": "active: a\n\n## a\nA\n\n```yaml\npolicy: {}\n```\n\n```yml\npolicy: {}\n```\n",
  "active-names-nothing": "active: ghost\n\n## a\nA\n- One.\n",
  "two-postures-wrong": `${policy("  gates: 3")}\n## b\nB\n\n\`\`\`yaml\npolicy:\n  close: {a: maybe}\n\`\`\`\n`,
};

/** Doctrines both verbs accept, at the edges of the grammar. */
const VALID: Record<string, string> = {
  crlf: policy("  gates:\n    plan-review: lite").replaceAll("\n", "\r\n"),
  empty: "",
  "no-active": "## a\nA\n- One.\n",
  "no-policy": "active: a\n\n## a\nA\n- One.\n",
  "empty-policy": policy("  {}"),
  "unknown-keys": policy("  gates: {plan-review: lite}\n  someday: {a: 1}\n  ask: {mode: paused, later: true}"),
  "integer-gate-names": policy("  gates: {b: lite, \"10\": off, 2: on, a: on}\n  lifts: {U1: R2, U0: R1}"),
  "sibling-fences": `active: a\n\n## a\n  Spaced – name\t\n- “quoted” \\ back\n\n\`\`\`yaml\nnot: a policy\n\`\`\`\n\n\`\`\`sh\necho hi\n\`\`\`\n\n\`\`\`yml\n# comment\nowner: x\npolicy: &p\n  close: {plan-review: file-only, final-gates: off}\n  ask: {two_way_timeout: 720h, digest: hourly, session_budget: 0x0A}\n  remediate: {on: [unlock-gate-fail]}\n\`\`\`   \n\n## b\n\n`,
  "same-slug-twice": "active: a\n\n## a\nFirst\n\n```yaml\npolicy: {gates: {plan-review: off}}\n```\n\n## a\nSecond\n\n```yaml\npolicy: {}\n```\n",
  "control-characters": "active: a\n\n## a\nBell\u0007 \u001f\u007f \u2028 \u{1f980} \"q\"\n- x\b\f\n",
};

const PROFILES: Record<string, string> = {
  list: "quick: [plan-review, final-gates]\nguarded:\n  require: [premise-gate, final-gates, user-impact]\n  forbid: [research]\n",
  "integer-names": "b: [x]\n\"7\": [y]\na: [plan-review]\n",
  "empty-list": "quick: []\n",
  "both-lists": "quick: {require: [a], forbid: [a]}\n",
  "bad-name": "Quick: [a]\n",
  "not-yaml": "quick: [a\n",
  "repeated-key": "quick: [a]\nquick: [b]\n",
  scalar: "3\n",
};

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function setup(dir: string): Promise<{ cases: Case[]; stop(): Promise<void> }> {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const root = realpathSync(dir);
  const write = (path: string, body: string): string => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    return path;
  };
  const checkout = (name: string): string => {
    write(join(root, name, ".git", "HEAD"), "ref: refs/heads/main\n");
    mkdirSync(join(root, name, "src", "deep"), { recursive: true });
    return join(root, name);
  };
  const repo = checkout("repo");

  const makeHome = (name: string, login: unknown = LOGIN): string => {
    const home = join(root, "homes", name);
    mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
    if (login !== undefined && login !== null) writeFileSync(join(home, ".eris", "yaks.json"), typeof login === "string" ? login : JSON.stringify(login), { mode: 0o600 });
    return home;
  };
  const link = (home: string, org = ORG) => join(home, ".eris", "doctrine", org);
  const pull = async (home: string, bundle = BUNDLE, org = ORG): Promise<string> => {
    const out = await materialize(home, org, { bundle, settings: SETTINGS, bundle_sha: await computeGatesBundleSha(bundle, SETTINGS) } as never, new Date("2026-11-17T12:00:00.000Z"));
    if (!out.ok) throw new Error(out.failure.what);
    return link(home, org);
  };
  /** Rewrite the manifest, or one file with its manifest hash kept true, so only a later check can object. */
  const manifest = (tree: string, change: (m: any) => void) => {
    const path = join(tree, "manifest.json");
    const m = JSON.parse(readFileSync(path, "utf8"));
    change(m);
    writeFileSync(path, `${JSON.stringify(m, null, 2)}\n`);
  };
  const rewrite = (tree: string, rel: string, change: (s: string) => string) => {
    const body = change(readFileSync(join(tree, rel), "utf8"));
    writeFileSync(join(tree, rel), body);
    manifest(tree, (m) => (m.files[rel] = sha256(body)));
  };

  const cases: Case[] = [];
  const add = (name: string, argv: string[], home: string, more: Partial<Case> = {}) => cases.push({ name, argv: ["doctrine", ...argv], env: { HOME: home, ...more.env }, cwd: more.cwd ?? repo, ...(more.bench ? { bench: true } : {}) });
  /** The three verbs over one home. */
  const all = (name: string, home: string, more: Partial<Case> = {}) => {
    add(`${name}: path`, ["path"], home, more);
    add(`${name}: gates`, ["gates"], home, more);
    add(`${name}: check`, ["check"], home, more);
  };

  const good = makeHome("good");
  await pull(good);
  add("path", ["path"], good, { bench: true });
  add("gates", ["gates"], good, { bench: true });
  add("check", ["check"], good);
  add("check --output json", ["check", "--output", "json"], good);
  add("check --json", ["check", "--json"], good);
  add("check --cite", ["check", "--cite"], good);
  all("from a subdirectory", good, { cwd: join(repo, "src", "deep") });
  add("gates --file, profiles from the pulled tree", ["gates", "--file", write(join(root, "docs", "one.md"), VALID.crlf!)], good);

  const broken = async (name: string, spoil: (tree: string) => void, bundle = BUNDLE): Promise<string> => {
    const home = makeHome(name);
    spoil(await pull(home, bundle));
    return home;
  };
  all("edited doctrine.md", await broken("edited", (t) => appendFileSync(join(t, "doctrine.md"), "- an edit\n")));
  all("edited loop", await broken("edited-loop", (t) => appendFileSync(join(t, "loops", "harmonize.md"), "x")));
  all("added file", await broken("added", (t) => writeFileSync(join(t, "notes.txt"), "hi")));
  all("added loop", await broken("added-loop", (t) => writeFileSync(join(t, "loops", "zz.md"), "hi")));
  all("removed file", await broken("removed", (t) => unlinkSync(join(t, "profiles.yaml"))));
  all("removed loops", await broken("removed-loops", (t) => rmSync(join(t, "loops"), { recursive: true })));
  all("no manifest", await broken("no-manifest", (t) => unlinkSync(join(t, "manifest.json"))));
  all("manifest is not JSON", await broken("manifest-garbage", (t) => writeFileSync(join(t, "manifest.json"), "{")));
  all("manifest is not a manifest", await broken("manifest-shape", (t) => manifest(t, (m) => (m.settings.staleness = "firm"))));
  all("manifest from an older contract", await broken("manifest-contract", (t) => manifest(t, (m) => (m.contract = "gates-contract/v1.4"))));
  all("manifest names another org", await broken("manifest-org", (t) => manifest(t, (m) => (m.org = OTHER))));
  all("manifest settings changed", await broken("manifest-settings", (t) => manifest(t, (m) => (m.settings.spend_cap_calls = 6000))));
  all("manifest carries an unknown setting", await broken("manifest-extra", (t) => manifest(t, (m) => (m.settings.later = true))));
  all("bundle no longer hashes to its sha", await broken("rehashed", (t) => rewrite(t, "doctrine.md", (s) => s.replace("Write it down after.", "Write it down."))));
  all("loop no longer hashes to its sha", await broken("rehashed-loop", (t) => rewrite(t, "loops/one-shot.md", (s) => `${s}\u{1f980}\u0001`)));
  all("policy no longer decodes", await broken("undecodable", (t) => rewrite(t, "doctrine.md", (s) => s.replace("max_rounds: 3", "max_rounds: 8"))));
  all("profile_default names nothing", await broken("dangling-profile", (t) => rewrite(t, "doctrine.md", (s) => s.replace("profile_default: spine", "profile_default: ghost"))));
  all("remediation loop names nothing", await broken("dangling-loop", (t) => rewrite(t, "doctrine.md", (s) => s.replace("loop: follow-up", "loop: ghost"))));
  all("doctrine.md has a problem", await broken("fence", (t) => rewrite(t, "doctrine.md", (s) => `${s}\n\`\`\`yaml\n`)));
  all("profiles.yaml is not YAML", await broken("profiles", (t) => rewrite(t, "profiles.yaml", () => "a: [b\n")));
  all("comment-only edit, hash kept true", await broken("comment", (t) => rewrite(t, "profiles.yaml", (s) => `# a comment\n${s}`)));
  all("stray file the manifest lists", await broken("stray", (t) => {
    writeFileSync(join(t, "notes.txt"), "hi");
    manifest(t, (m) => (m.files["notes.txt"] = sha256("hi")));
  }));
  all("dangling link", await broken("dangling", (t) => renameSync(realpathSync(t), join(dirname(t), "gone"))));
  add("scoped policy: path", ["path"], await broken("scoped", () => {}, SCOPED));
  add("org floor: path", ["path"], await broken("floored", () => {}, FLOORED));
  all("a directory where the link belongs", await broken("plain-dir", (t) => {
    const real = realpathSync(t);
    unlinkSync(t);
    renameSync(real, t);
  }));

  all("no tree", makeHome("no-tree"));
  all("no login", makeHome("no-login", null));
  all("empty login", makeHome("empty-login", {}));
  all("login is not JSON", makeHome("login-garbage", "{"));
  all("login token names no org", makeHome("login-plain", { url: LOGIN.url, token: "plain" }));
  const loose = makeHome("login-loose");
  await pull(loose);
  chmodSync(join(loose, ".eris", "yaks.json"), 0o644);
  all("login file is world-readable", loose);
  const cleartext = makeHome("login-cleartext", { url: "http://gates.example.com", token: LOGIN.token });
  await pull(cleartext);
  all("login URL is cleartext", cleartext);
  const hosted = makeHome("login-https", { token: LOGIN.token });
  await pull(hosted);
  all("login with the default URL", hosted);

  const linkedLogin = makeHome("login-linked", null);
  await pull(linkedLogin);
  writeFileSync(join(root, "homes", "yaks.json"), JSON.stringify(LOGIN), { mode: 0o600 });
  symlinkSync(join(root, "homes", "yaks.json"), join(linkedLogin, ".eris", "yaks.json"));
  all("login file is a link", linkedLogin);

  const two = makeHome("two-orgs", { ...LOGIN, orgs: { [OTHER]: { token: tokenFor(OTHER) } } });
  await pull(two);
  await pull(two, { ...BUNDLE, active: "lock-in" } as GatesOrgBundle, OTHER);
  all("two orgs, the default", two);
  all("two orgs, ERIS_ORG picks one", two, { env: { ERIS_ORG: OTHER } });
  all("ERIS_ORG not signed in", good, { env: { ERIS_ORG: OTHER } });
  all("ERIS_ORG malformed", good, { env: { ERIS_ORG: "acme" } });
  all("ERIS_YAKS_TOKEN for another org", two, { env: { ERIS_YAKS_TOKEN: tokenFor(OTHER), ERIS_YAKS_URL: LOGIN.url } });
  all("ERIS_YAKS_TOKEN with no URL", makeHome("token-only", null), { env: { ERIS_YAKS_TOKEN: LOGIN.token } });
  const manifestRepo = checkout("manifest-repo");
  write(join(manifestRepo, "eris.yaml"), `# the org\nrepo:\n  org: ${OTHER}\n  name: web\n`);
  all("repo.org in eris.yaml", two, { cwd: join(manifestRepo, "src") });
  write(join(manifestRepo, "worktree", ".git"), "gitdir: ../.git/worktrees/x\n");
  all("a worktree inside a repo that names an org", two, { cwd: join(manifestRepo, "worktree") });
  const orgless = checkout("orgless-repo");
  write(join(orgless, "eris.yaml"), "repo:\n  name: web\n");
  all("eris.yaml names no org", good, { cwd: orgless });
  const badManifest = checkout("bad-manifest-repo");
  write(join(badManifest, "eris.yaml"), "repo:\n  org: acme\n");
  all("eris.yaml names a malformed org", good, { cwd: badManifest });

  const bare = makeHome("bare", null);
  for (const [kind, docs] of [["invalid", INVALID], ["valid", VALID]] as const) {
    for (const [name, body] of Object.entries(docs)) {
      const file = write(join(root, "docs", kind, `${name}.md`), body);
      for (const argv of [["check"], ["check", "--json"], ["check", "--cite"], ["gates"]]) add(`${kind} ${name}: ${argv.join(" ")}`, [...argv, "--file", file], bare);
    }
  }
  const doc = join(root, "docs", "one.md");
  for (const [name, body] of Object.entries(PROFILES)) add(`profiles ${name}`, ["gates", "--file", doc, `--profiles=${write(join(root, "docs", "profiles", `${name}.yaml`), body)}`], bare);
  add("profiles file missing", ["gates", "--file", doc, "--profiles", join(root, "nope.yaml")], bare);
  add("gates: --file missing", ["gates", "--file", join(root, "nope.md")], bare);
  add("check: --file missing", ["check", "--file", join(root, "nope.md")], bare);
  add("gates: --file is a directory", ["gates", "--file", root], bare);
  add("check: --file is a directory", ["check", "--file", root], bare);
  const relative = join(repo, "local.md");
  write(relative, VALID["sibling-fences"]!);
  add("a relative --file", ["check", "--file=local.md", "--output=json"], bare);
  symlinkSync(relative, join(repo, "linked.md"));
  add("a linked --file", ["gates", "--file", "linked.md"], bare);

  symlinkSync(join(root, "gone.md"), join(repo, "dangling.md"));
  add("a dangling --file: gates", ["gates", "--file", "dangling.md"], bare);
  add("a dangling --file: check", ["check", "--file", "dangling.md"], bare);

  return { cases, stop: async () => rmSync(root, { recursive: true, force: true }) };
}
