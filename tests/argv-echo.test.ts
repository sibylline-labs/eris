/**
 * What eris prints about a word it refuses. A value pasted without its quotes
 * (`--reason leaked <credential>`) turns into an operand, and the refusal is
 * written before any verb's secret scan runs, so it lands on the terminal and
 * in an agent's transcript.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateTarget } from "../plugins/gate/record";
import { surfaceLedger } from "../plugins/gate/surface-lock";
import { shownWord } from "../src/cli/output";
import { main } from "../src/main";
import { REPO } from "./helpers/blackbox";

/** Shaped like a credential, assembled here so no literal trips a secret scanner. */
const CRED = `${"gh"}${"p_"}${"Ab3".repeat(12)}`;
const HIDDEN = `<${CRED.length} characters, not shown: may be a secret>`;

let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "eris-argv-echo-"));
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

async function run(argv: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const code = await main(argv, { HOME: home, PATH: process.env.PATH }, { stdout: { write: (s) => (stdout += s) }, stderr: { write: (s) => (stderr += s) } });
  return { code, stdout, stderr };
}

/** Whether `text` holds any 8-character run of the credential: a cut-off echo is still a leak. */
const leaks = (text: string): boolean => Array.from({ length: CRED.length - 7 }, (_, i) => CRED.slice(i, i + 8)).some((part) => text.includes(part));

describe("a word that could be a secret", () => {
  // admits: boundary-io: each refusal builds its own text, so one that prints the word it refused is seen only by running that command line.
  it.each<[string, readonly string[]]>([
    ["an operand past the last", ["surface", "lock", "auth", "--reason", "leaked", CRED]],
    ["an operand after --", ["completion", "bash", "--", CRED]],
    ["an operand of a verb with its own refusal", ["yak", "issue", CRED]],
    ["a flag's name", ["surface", "lock", "auth", `--${CRED}`]],
    ["a dash-led word where a value belongs", ["surface", "lock", "auth", "--reason", `-${CRED}`]],
    ["the value of a flag where a value belongs", ["surface", "lock", "auth", "--reason", `--note=${CRED}`]],
    ["a command", [CRED]],
    ["a group's command", ["gate", CRED]],
    ["a group's command, in a failure block", ["yak", CRED]],
    ["a nested group's command", ["yak", "config", CRED]],
    ["a plugin's command behind Hera", ["bus", CRED]],
    ["the --output format", ["--output", CRED, "yak"]],
    ["the sub of a command with no JSON rendering", ["--output", "json", "login", CRED]],
    ["a flag's value on a command with no JSON rendering", ["--output", "json", "login", `--url=${CRED}`]],
    ["a skill name", ["skills", "install", CRED]],
    ["a directory", ["skills", "lint", CRED]],
    ["a loop name", ["loop", "launch", `${CRED}/`, "ABC-1", "--cwd", "/"]],
    ["a loop's issue", ["loop", "resolve", CRED]],
    ["a loop session", ["loop", "status", CRED]],
    ["a record sha", ["gates", "show", "receipt", CRED]],
    ["a retention action", ["gates", "retention", CRED]],
    ["a contract name", ["gate", "schema", CRED]],
    ["a doctrine settings action", ["doctrine", "settings", CRED]],
    ["a discover kind", ["yak", "discover", CRED]],
    ["a members action", ["org", "members", CRED]],
    ["a member id", ["org", "members", "deactivate", CRED]],
    ["an admin action", ["org", "members", "admin", CRED]],
    ["an admin's member id", ["org", "members", "admin", "grant", CRED]],
    ["an invites action", ["org", "invites", CRED]],
    ["a GitHub username", ["org", "invites", "create", `${CRED}-`]],
    ["an invite id", ["org", "invites", "revoke", CRED]],
    ["a webhook source", ["org", "webhooks", CRED]],
    ["a webhook action", ["org", "webhooks", "logfire", CRED]],
    ["a report id", ["yak", "status", `${CRED}!`]],
    ["a checkpoint's report id", ["yak", "checkpoint", `${CRED}!`, "--stage", "triaged", "--note", "x"]],
  ])("given as %s is refused by its length, not its text", async (_what, argv) => {
    /** When a refusal repeats the word, a credential pasted without quotes is on the terminal and in the transcript: observed in both streams of the command. */
    const r = await run(argv);
    const said = r.stdout + r.stderr;
    expect({ refused: r.code !== 0, leaks: leaks(said), said: said.includes("characters, not shown: may be a secret>") }).toEqual({ refused: true, leaks: false, said: true });
  });

  // admits: boundary-io: these two are refused only once the command has a login, so they are called where the text is built.
  it("given as a surface or a gate name is refused by its length, not its text", () => {
    /** When `eris surface lock <name>` or `eris gate record <gate>` repeats a name it does not know, the credential is on the terminal: observed as the thrown failure's text. */
    const said = [() => surfaceLedger(REPO, ".claude/surfaces.yml", CRED), () => validateTarget([CRED], "ABC-1")].map((refused) => {
      try {
        refused();
      } catch (e) {
        return JSON.stringify([(e as Error).message, e]);
      }
      return "accepted";
    });
    expect(said.map((s) => ({ leaks: leaks(s), named: s.includes(HIDDEN) }))).toEqual([{ leaks: false, named: true }, { leaks: false, named: true }]);
  });

  it("names where it sits, how long it is and the flag before it", async () => {
    /** When the refusal says only that something was withheld, the caller cannot tell which word to quote: observed as the whole ERROR line. */
    const r = await run(["surface", "lock", "auth", "--reason", "leaked", CRED]);
    expect(r.stderr).toStartWith(`ERROR Unexpected arg '${HIDDEN}' (argument 4, after --reason: quote a value that holds spaces) (usage: eris surface lock <name>`);
    expect((await run(["completion", "bash", "--", CRED])).stderr).toBe(`ERROR Unexpected arg '${HIDDEN}' (argument 2) (usage: eris completion bash)\n`);
  });
});

describe("shownWord", () => {
  it("shows a mistyped command or flag as typed", () => {
    /** When a plain word is withheld, `eris statsu` no longer says which word was wrong: observed at the shown text. */
    const plain = ["statsu", "Login", "disconnect-githbu", "linear_teams", "--dry-runn", "-help", "--new-issue-window-minute", "-", "-5", "42", "--output=json"];
    expect(plain.map(shownWord)).toEqual(plain);
  });

  it("withholds everything else, keeping a flag's name", () => {
    /** When a password, a passphrase or a key slips through as a plain word, every refusal prints it: observed at the shown text. */
    const hidden = ["hunter2", "aBcDeFgHiJ", "correct-horse-battery-staple", "abcdefghijklmnopqrst", "two words", "a\nslug: x", "/etc/passwd"];
    for (const w of hidden) expect(shownWord(w)).toBe(`<${w.length} characters, not shown: may be a secret>`);
    expect(shownWord("--token=hunter2")).toBe("--token=<7 characters, not shown: may be a secret>");
  });
});
