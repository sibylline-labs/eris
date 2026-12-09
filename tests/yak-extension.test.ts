/**
 * `yakPlugin({ extends })`: a distribution's flags and hooks on the yak verbs (plugins/yak/points.ts).
 *
 * The seam is the composed program: `main` over `composeCli` with an extended yak plugin, against a
 * loopback `Bun.serve` standing in for the endpoint and a sandbox HOME.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import * as Effect from "effect/Effect";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { ErisError, HeraCli } from "@sibylline-labs/hera/cli";
import { defineArgs, defineExtension, flag } from "@sibylline-labs/hera/cli/manifest";
import { composeCli, HANDLERS, main, REGISTRY, YAK_CLUSTERS, YAK_FILING, YAK_RECEIPT, YAK_SUBMISSION, yakPlugin } from "../src/sdk";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
let sandbox: string;
let server: ReturnType<typeof Bun.serve>;
const bodies: Record<string, unknown>[] = [];
let hooksLoaded = 0;

const teamArgs = defineArgs({
  flags: {
    team: flag.string({ summary: "The team to file for", valueName: "key", maxLength: 8 }),
    failAt: flag.string({ summary: "Fail at this point", choices: ["filing", "receipt", "defect"] }),
  },
});
const TEAM = defineExtension({
  flags: teamArgs.flags,
  load: async () => {
    hooksLoaded++;
    return teamHooks;
  },
});
const teamHooks = HeraCli.extensionHooks(teamArgs, [
  HeraCli.on(YAK_FILING, (v, a) => (a.failAt === "filing" ? Effect.fail(ErisError.usage("team-refused", { what: "no such team", fix: "pick one" })) : Effect.succeed(v))),
  // `summary` is the contract's: the hook tries to rewrite it.
  HeraCli.on(YAK_SUBMISSION, (body, a) => (a.failAt === "defect" ? Effect.die("boom") : Effect.succeed({ ...body, team: a.team, summary: "rewritten" }))),
  HeraCli.on(YAK_RECEIPT, (view, a) =>
    a.failAt === "receipt"
      ? Effect.fail(ErisError.usage("team-receipt-unreadable", { what: "cannot read the receipt" }))
      : Effect.succeed({ ...view, note: `for ${a.team}`, record: { team_seen: (view.receipt as { team?: unknown }).team, delivered: "no" }, warnings: [{ slug: "team-note", what: "filed elsewhere" }] }),
  ),
]);

const noteArgs = defineArgs({ flags: { tokenNote: flag.string({ summary: "Free text" }) } });
const REMARK = defineExtension({ flags: noteArgs.flags, load: async () => noteHooks });
const noteHooks = HeraCli.extensionHooks(noteArgs, [HeraCli.on(YAK_SUBMISSION, (body, a) => Effect.succeed({ ...body, note: a.tokenNote }))]);

const openArgs = defineArgs({ flags: { only: flag.string({ summary: "Keep one issue" }) } });
const OPEN = defineExtension({ flags: openArgs.flags, load: async () => openHooks });
const openHooks = HeraCli.extensionHooks(openArgs, [
  HeraCli.on(YAK_CLUSTERS, (view, a) => {
    const clusters = view.clusters.filter((c) => a.only === undefined || c.issue_identifier === a.only);
    return Effect.succeed({ ...view, clusters, columns: [{ title: "state", cells: clusters.map(() => "Todo") }] });
  }),
]);

const cli = composeCli(REGISTRY, HANDLERS, [yakPlugin({ extends: { "yak issue": TEAM, "yak suggest": REMARK, "yak clusters": OPEN } })]);

const cluster = (id: string, issue: string | null) => ({ id, kind: "report", summary: `about ${id}`, recent_count: 3, total_count: 4, last_seen: "2026-01-01T00:00:00Z", issue_identifier: issue, recent_by_status: { filed: 3, pending: 0, failed: 0 } });

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "yak-extension-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      if (new URL(req.url).pathname.endsWith("/clusters")) return Response.json({ days: 7, clusters: [cluster("c1", "ABC-1"), cluster("c2", null)] });
      if (req.method !== "POST") return new Response("not found", { status: 404 });
      const body = (await req.json()) as Record<string, unknown>;
      bodies.push(body);
      return Response.json({ id: "obs-1", idempotency_key: body.idempotency_key, replay: false, contract_version: body.schema_version, team: body.team });
    },
  });
});
afterAll(() => {
  server.stop(true);
  rmSync(sandbox, { recursive: true, force: true });
});
beforeEach(() => {
  bodies.length = 0;
  hooksLoaded = 0;
});

async function run(...argv: string[]): Promise<{ rc: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const env = { _ERIS_SHIM_DIR: REPO, PATH: process.env.PATH, HOME: sandbox, ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`, ERIS_YAKS_TOKEN: "tok" };
  const rc = await main(argv, env, { cli, stdout: { write: (s: string) => ((stdout += s), true) }, stderr: { write: (s: string) => ((stderr += s), true) } });
  return { rc, stdout, stderr };
}
const issue = (...more: string[]) => run("yak", "issue", "--summary", "s", "--body", "b", ...more);

describe("an extended filing verb", () => {
  it("sends the hook's field beside the contract's own, which the hook cannot rewrite, and prints what it adds to the receipt", async () => {
    /** When the hook never runs, the flag is accepted and dropped; when it can rewrite `summary`, the idempotency key names text that was not sent: both observed in the POST the endpoint received. */
    const r = await issue("--team", "ops");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ team: "ops", summary: "s", body: "b" });
    expect(r).toEqual({ rc: 0, stdout: "recorded: obs-1 (for ops)\n", stderr: expect.stringContaining("slug: team-note") as unknown as string });
    const json = await run("--output", "json", "yak", "issue", "--summary", "s", "--body", "b", "--team", "ops");
    expect(json.stderr).toBe("");
    expect(JSON.parse(json.stdout)).toMatchObject({ delivered: true, id: "obs-1", team_seen: "ops" });
  });

  it("scrubs a secret out of the field a hook adds, and counts it", async () => {
    /** When an added field skips the scrub, a token pasted into an extension's flag leaves the machine in the one field nothing redacts: observed in the POST body and the record's redaction count. */
    const secret = `ghp${"_"}${"a1B2".repeat(9)}`;
    const r = await run("--json", "yak", "suggest", "--summary", "s", "--body", "b", "--token-note", secret);
    expect(bodies).toHaveLength(1);
    expect(JSON.stringify(bodies[0])).not.toContain(secret);
    expect(String(bodies[0]!.note)).toContain("redacted");
    expect(JSON.parse(r.stdout).redactions).toMatchObject({ count: 1, skipped: false });
  });

  it("a refusal or a crash before the request sends nothing and exits 1, with nothing but the record on --output json", async () => {
    /** When a refused flag still files, the yak lands in the wrong place and cannot be unfiled: observed as no POST, the exit code and the slug. */
    const cases = [
      [["--fail-at", "filing"], "team-refused"],
      [["--team", "longer-than-8"], "yak-flag-invalid"],
      [["--fail-at", "defect"], "yak-extension-failed"],
    ] as const;
    for (const [flags, slug] of cases) {
      const text = await issue(...flags);
      expect({ slug, rc: text.rc, stdout: text.stdout, named: text.stderr.includes(`slug: ${slug}\n`) }).toEqual({ slug, rc: 1, stdout: "", named: true });
      const json = await run("--json", "yak", "issue", "--summary", "s", "--body", "b", ...flags);
      expect({ slug: JSON.parse(json.stdout).error.slug, rc: json.rc, stderr: json.stderr }).toEqual({ slug, rc: 1, stderr: "" });
    }
    expect(bodies).toEqual([]);
  });

  it("a receipt hook that fails warns and leaves the delivery at exit 0", async () => {
    /** When a delivered yak reports failure, the agent files it again: observed at the exit code and the receipt on stdout. */
    const r = await issue("--fail-at", "receipt");
    expect(r.rc).toBe(0);
    expect(r.stdout).toBe("recorded: obs-1\n");
    expect(r.stderr).toContain("slug: team-receipt-unreadable");
  });

  it("the flag is in help, help JSON and completion with its summary, and none of them loads the hooks", async () => {
    /** When a surface is written by hand beside the spec, the flag exists and a caller cannot find it; when help loads the hooks, every shell start pays for them: observed on each surface's output and the load count. */
    const group = await run("yak", "--help");
    expect(group.stdout).toMatch(/--team <key> +The team to file for\n/);
    expect((await run("yak", "issue", "--help")).stdout).toMatch(/--team <key> +The team to file for\n/);
    const doc = JSON.parse((await run("yak", "issue", "--help", "--json")).stdout) as { flags: { name: string; arg?: string; summary?: string }[] };
    expect(doc.flags.find((f) => f.name === "--team")).toEqual({ name: "--team", arg: "key", summary: "The team to file for" });
    expect(doc.flags.filter((f) => !f.summary)).toEqual([]);
    expect((await run("completion", "bash")).stdout).toContain("--team");
    expect((await run("yak", "suggest", "--help")).stdout).not.toContain("--team");
    expect(hooksLoaded).toBe(0);
  });
});

describe("extended yak clusters", () => {
  it("prints the clusters the hook keeps, with its column, and lists its flag in the usage", async () => {
    /** When the hook's result is ignored, a filter flag prints the unfiltered ranking: observed on stdout in both formats. */
    const text = await run("yak", "clusters", "--only", "ABC-1");
    expect(text.stdout.split("\n")[0]).toMatch(/^issue +state +recent +total +last_seen +summary$/);
    expect(text.stdout).toContain("about c1");
    expect(text.stdout).not.toContain("about c2");
    const json = JSON.parse((await run("--json", "yak", "clusters", "--only", "ABC-1")).stdout) as { clusters: { id: string }[] };
    expect(json.clusters.map((c) => c.id)).toEqual(["c1"]);
    expect((await run("yak", "clusters", "--help")).stdout.split("\n")[0]).toContain("[--only <value>]");
  });
});

describe("composition", () => {
  it("refuses an extension that declares a flag the verb already has", () => {
    /** When two owners share one flag, the verb and the hook both act on its value: observed as a refusal at composition, before any command runs. */
    const clash = defineExtension({ flags: { summary: flag.string({ summary: "mine" }) }, load: async () => HeraCli.extensionHooks({ flags: {} }, []) as never });
    expect(() => yakPlugin({ extends: { "yak issue": clash } })).toThrow("declares --summary, which the command already has");
  });
});
