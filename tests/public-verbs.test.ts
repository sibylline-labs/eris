/**
 * The product verbs this build promises: every command path below answers `--help` from the program
 * under test (the checkout's shim, or a compiled binary under ERIS_BIN), names its flags there, and
 * reaches its own handler when it is called without them.
 *
 * The list is written by hand on purpose. It is the contract other repositories and CI jobs call this
 * CLI by, so deriving it from the registry would let a dropped row delete its own assertion.
 */

import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const box = sandbox();
afterAll(() => box.cleanup());

/** Command path, then the flags its help must name. */
const VERBS: ReadonlyArray<readonly [path: string, flags: readonly string[]]> = [
  ["gates init", ["--org", "--apply-ruleset", "--dry-run"]],
  ["gate monotone", ["--base", "--registry", "--issue"]],
  ["gate schema", []],
  ["gate linear-review", ["--issue", "--pr", "--repo", "--wait", "--no-wait", "--dry-run", "--actor"]],
  ["gate parity", ["--old", "--new", "--corpus", "--mode", "--normalize", "--out", "--input-mode", "--timeout"]],
  ["gate remediate", ["--issue", "--on", "--doctrine", "--cwd", "--actor"]],
  ["gate check", ["--unlock"]],
  ["gate record", ["--review-report", "--mandate"]],
  ["gate skip", ["--mandate"]],
  ["org-skills install", ["--project", "--switch-global"]],
  ["ask", ["--issue", "--option", "--recommend", "--blocking", "--door"]],
  ["ask wait", ["--timeout"]],
  ["ask list", ["--open", "--issue"]],
  ["ask show", []],
  ["ask withdraw", ["--note"]],
  ["ask stats", ["--since"]],
  ["mandate use", ["--scope", "--mandate", "--session"]],
  ["mandate request", ["--scope", "--wait", "--timeout"]],
  ["mandate mint", ["--scope", "--parent"]],
  ["mandate revoke", ["--mandate", "--session"]],
  ["mandate inspect", ["--mandate", "--session"]],
  ["mandate list", ["--session"]],
  ["mandate status", []],
  ["mandate tree", ["--session"]],
  ["mandate signers list", []],
  ["mandate signers revoke", []],
  ["mandate break-glass veto", []],
  ["mandate requests list", []],
  ["mandate requests reject", []],
  ["mandate policy get", []],
  ["mandate policy set", ["--file", "--ceiling-exp", "--ceiling-max-depth", "--ceiling-max-uses", "--default-exp", "--default-max-depth", "--default-max-uses", "--browser-mode", "--browser-deny", "--clear-browser-deny", "--expected-version", "--dry-run", "--mandate", "--session", "--no-wait", "--no-open", "--timeout"]],
  ["mandate passkeys remove", []],
  ["bus run", ["--detach", "--replace"]],
  ["bus status", []],
  ["bus subscribe", ["--from-now", "--where", "--exclude", "--preset"]],
  ["bus machines", []],
  ["bus recent", ["--limit"]],
  ["bus unsubscribe", ["--member"]],
  ["bus unwatch", ["--all"]],
  ["bus pending", ["--channel-session"]],
  ["bus pull", ["--since", "--limit"]],
  ["bus lease", ["--subscribe", "--publish", "--ttl"]],
  ["bus send", ["--to", "--kind"]],
  ["bus roster", ["--active-within"]],
  ["bus channel", ["--session"]],
  ["bus ack", ["--all"]],
  ["demeter connect-github", []],
  ["demeter templates", []],
  ["demeter triggers", []],
  ["demeter connectors", []],
  ["demeter run", ["--repo", "--issue", "--prompt"]],
  ["demeter runs", ["--status", "--limit"]],
  ["demeter cancel", []],
  ["demeter attach", []],
  ["workbench setup", ["--targets", "--workspace-root", "--yes"]],
  ["workbench status", []],
  ["workbench uninstall", ["--targets"]],
  ["workbench doctor", []],
  ["acp loop", ["--doctrine", "--trace"]],
  ["advisor ask", ["--model", "--backend", "--context", "--file", "--transcript", "--session", "--diff", "--stdin", "--max-tokens", "--base-url", "--no-redact"]],
  ["advisor mcp", ["--model", "--backend", "--limit", "--max-tokens", "--base-url"]],
  ["advisor status", []],
  ["advisor set", ["--backend", "--limit", "--max-tokens", "--subagents", "--base-url"]],
  ["advisor on", []],
  ["advisor off", []],
  ["advisor setup", ["--harness", "--model", "--backend", "--no-skill", "--dry-run"]],
  ["advisor uninstall", ["--harness", "--dry-run"]],
  ["settings notifications", ["--push", "--slack", "--email"]],
  ["checks report", ["--tool", "--verdict", "--slug", "--duration-ms"]],
  ["checks stats", ["--repo", "--days", "--source"]],
];

const UNKNOWN = /unknown (?:\S+ )?command/i;

describe("the public command surface", () => {
  it.each(VERBS.map(([path, flags]) => [path, flags] as const))("eris %s --help resolves and names its flags", async (path, flags) => {
    /** When a verb or flag another repository calls is dropped from a plugin's rows, or its plugin is left out of the build, the caller's job fails on "Unknown command": observed at the help document of the program under test. */
    const r = await box.run([...path.split(" "), "--help", "--json"]);
    expect({ path, status: r.status, unknown: UNKNOWN.test(r.stderr) }).toEqual({ path, status: 0, unknown: false });
    const doc = JSON.parse(r.stdout) as { path: string; flags: { name: string }[] };
    expect(doc.path).toBe(path);
    expect(doc.flags.map((f) => f.name)).toEqual(expect.arrayContaining([...flags]));
  });

  it.each(["advisor", "gates", "org-skills", "ask", "mandate", "bus", "demeter", "settings", "checks"])("eris %s reaches its own handler", async (group) => {
    /** When a group's rows ship but its handler module cannot load (a missing package, a file left out of the binary), help served from the rows still passes: observed by running the bare group, which prints the handler's own usage text. */
    const r = await box.run([group]);
    expect({ group, status: r.status, usage: r.stdout.startsWith(`Usage: eris ${group}`) }).toEqual({ group, status: 0, usage: true });
  });
});
