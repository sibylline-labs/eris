/**
 * `eris socrates dream`: what it sends for a dry run, an apply and a reset, how it waits for a run, and
 * what a failed or unfinished run exits with. Driven in-process over the `SocratesDeps` seams.
 */

import { beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runSocrates } from "../plugins/socrates/submit";
import { CliExit } from "../src/cli/ts-verb";
import { ENDPOINT, TOKEN } from "./helpers/socrates-fake";

const REPO = resolve(import.meta.dir, "..");
type Raw = Record<string, unknown>;
const golden = JSON.parse(readFileSync(join(REPO, "tests/fixtures/socrates-contract-v1.json"), "utf8")) as { messages: { dream: { response: { accept: Raw[] } } } };
const [DONE, RUNNING, FAILED, RESET] = golden.messages.dream.response.accept as [Raw, Raw, Raw, Raw];
const RUN_ID = String(DONE["run_id"]);

let calls: { method: string; path: string; body: unknown }[];
let replies: Response[];
let slept: number;
beforeEach(() => {
  calls = [];
  replies = [];
  slept = 0;
});

async function drive(args: string[], format: "text" | "json" = "text") {
  let stdout = "";
  let stderr = "";
  const ctx = {
    erisDir: REPO,
    env: { HOME: join(REPO, ".scratch", "no-such-home"), ERIS_YAKS_URL: ENDPOINT, ERIS_YAKS_TOKEN: TOKEN },
    format,
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
  };
  const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", path: new URL(String(input)).pathname, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    return replies.length > 1 ? replies.shift()! : replies[0]!.clone();
  }) as typeof fetch;
  let rc: number;
  try {
    rc = await runSocrates(["dream", ...args], ctx, { fetch: send, sleep: async (ms) => void (slept += ms) });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr, slug: stderr.split("\n").find((l) => l.startsWith("slug: "))?.slice("slug: ".length) };
}

describe("eris socrates dream", () => {
  it("is a dry run by default, waits for the run and prints each proposal", async () => {
    /** When the default sends anything but dry_run true, a bare command files review issues; when the wait POSTs, it starts a second run. */
    replies = [Response.json({ ...RUNNING, dry_run: true }), Response.json({ ...RUNNING, dry_run: true }), Response.json(DONE)];
    const r = await drive(["--team", "ENG"]);
    expect(r.rc).toBe(0);
    expect(calls).toEqual([
      { method: "POST", path: "/v1/socrates/dream", body: { schema_version: "1.0.0", dry_run: true, team: "ENG" } },
      { method: "GET", path: `/v1/socrates/dream/${RUN_ID}`, body: undefined },
      { method: "GET", path: `/v1/socrates/dream/${RUN_ID}`, body: undefined },
    ]);
    expect(r.stdout).toContain("dry run: 1 proposal, nothing filed\n  demote entry_3 (org Canon -> ENG Canon): Widget API retries\n");
    expect(r.stdout).toContain("withheld: retire entry_1 (deadbeef), rejected; asked again after Nov-27\n");
    expect(r.stderr).toBe(`Canon dream ${RUN_ID} is running\n`);
  });

  it("--apply files, --run reads a run without starting one, and json is the endpoint's record", async () => {
    /** When --apply does not reach the wire, nothing is ever filed; when --run POSTs, reading a run starts another. */
    replies = [Response.json({ ...DONE, dry_run: false })];
    const applied = await drive(["--apply"], "json");
    expect(JSON.parse(applied.stdout)).toEqual({ ...DONE, dry_run: false });
    expect(calls[0]?.body).toEqual({ schema_version: "1.0.0", dry_run: false });
    calls = [];
    expect((await drive(["--run", RUN_ID])).rc).toBe(0);
    expect(calls).toEqual([{ method: "GET", path: `/v1/socrates/dream/${RUN_ID}`, body: undefined }]);
  });

  it("--reset-tombstones counts without --apply and clears with it", async () => {
    /** When a bare reset sends dry_run false, previewing the count deletes every remembered rejection. */
    replies = [Response.json({ ...RESET, dry_run: true })];
    expect((await drive(["--reset-tombstones", "--hash", "12345678"])).stdout).toBe("2 rejections would be cleared; clear with --apply\n");
    expect(calls[0]?.body).toEqual({ schema_version: "1.0.0", dry_run: true, reset_tombstones: true, hash: "12345678" });
    replies = [Response.json(RESET)];
    expect((await drive(["--reset-tombstones", "--apply"])).stdout).toBe("cleared: 2 rejections\n");
  });

  it("a failed run, and one still running when the wait ends, exit 1 with nothing on stdout", async () => {
    /** When either exits 0, a script reads an audit that filed nothing as done. */
    replies = [Response.json(FAILED)];
    expect(await drive(["--apply"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-dream-failed" });
    replies = [Response.json(RUNNING)];
    const pending = await drive([]);
    expect(pending).toMatchObject({ rc: 1, stdout: "", slug: "socrates-dream-pending" });
    expect(pending.stderr).toContain(`fix: eris socrates dream --run ${RUN_ID}`);
    expect(slept).toBe(12 * 60_000);
  });

  it("refuses flags that contradict each other before sending anything", async () => {
    /** When --dry-run loses to --apply, a command typed as safe files issues. */
    for (const args of [["--dry-run", "--apply"], ["--hash", "12345678"], ["--run", RUN_ID, "--apply"], ["--reset-tombstones", "--hash", "C0FFEE"]]) {
      expect(await drive(args)).toMatchObject({ rc: 1, stdout: "", slug: "socrates-flag-required" });
    }
    expect(calls).toEqual([]);
  });
});
